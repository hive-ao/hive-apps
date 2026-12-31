/**
 * 재생 한 건의 시작·멈춤·기록. PC마다 하나만 돈다. 키 값은 메모리에만 두고 기록과 오류 글에서 지운다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { randomBytes } from 'node:crypto';
import { appNeed, keyNeed, writesNeed } from './grants.mjs';
import { createCoreLinks } from './core-link.mjs';
import { fingerprint, keyNamesOf } from './scenario.mjs';

const STOP_WAIT = 10_000;

export function createPlayer({ api, store, grants, idleMs }) {
  /** 도는(또는 준비하는) 재생. worker id → 상태 */
  const active = new Map();
  const links = createCoreLinks({
    api,
    idleMs,
    isBusy: (worker) => active.has(worker),
    onEvent: (worker, message) => event(worker, message),
    onDown: (worker, reason) => {
      const live = active.get(worker);
      if (live?.run) finish(live, live.stopBy ? { outcome: 'stopped', by: live.stopBy } : { outcome: 'failed', error: reason });
    },
  });

  const scrub = (live, value) => {
    if (typeof value === 'string') return live.secrets.reduce((text, secret) => text.split(secret).join('***'), value);
    if (Array.isArray(value)) return value.map((v) => scrub(live, v));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(live, v)]));
    return value;
  };

  function finish(live, { outcome, by, error }) {
    const { run } = live;
    if (run.state !== 'running') return;
    run.state = outcome;
    run.endedAt = new Date().toISOString();
    if (by) run.by = by;
    if (error) run.error = scrub(live, String(error));
    store.saveRun(run);
    active.delete(run.worker);
    live.secrets = [];
    live.ended();
    notify(run);
  }

  function notify(run) {
    const word = { passed: '통과', failed: '실패', stopped: '멈춤' }[run.state];
    api('notify', {
      title: `데스크톱 재생 ${word} — ${run.title}`,
      body: `실행 ${run.id} · ${run.workerName}${run.by ? ` · ${run.by}` : ''}${run.error ? ` · ${run.error}` : ''}`,
      level: run.state === 'failed' ? 'warning' : 'info',
    }).catch((error) => process.stderr.write(`notify: ${error.message}\n`));
  }

  function event(worker, message) {
    const live = active.get(worker);
    if (!live?.run || message.run !== live.run.id) return;
    const { run } = live;
    if (message.event === 'scene') {
      const at = run.scenes.findIndex((s) => s.scene === message.scene);
      if (at < 0) return;
      const entry = { scene: message.scene, outcome: message.outcome };
      for (const field of ['error', 'found', 'texts']) if (message[field] !== undefined) entry[field] = scrub(live, message[field]);
      // 값을 넣는 장면의 화면은 코어가 실어 와도 남기지 않는다.
      if (message.shot && !live.secretScenes.has(message.scene)) entry.shot = store.saveShot(run.id, at, Buffer.from(message.shot, 'base64'));
      if (live.skip.has(message.scene)) entry.outcome = 'skipped';
      run.scenes[at] = entry;
      store.saveRun(run);
    } else if (message.event === 'done') {
      let { outcome, by } = message;
      if (outcome === 'stopped') by = live.stopBy === 'revoke' && by !== 'esc' ? 'revoke' : (by ?? live.stopBy);
      finish(live, { outcome, by, error: message.error });
    }
  }

  async function stopRun(live, by) {
    live.stopBy ??= by;
    if (!live.run) return; // 준비 중 — play 를 보내기 전에 멈춘다.
    const done = live.done;
    try {
      await links.request(live.run.worker, 'stop', { run: live.run.id });
    } catch (error) {
      finish(live, { outcome: 'stopped', by: live.stopBy, error: `코어에 멈춤을 전하지 못했다: ${error.message}` });
    }
    let timer;
    await Promise.race([done, new Promise((resolve) => { timer = setTimeout(resolve, STOP_WAIT); })]);
    clearTimeout(timer);
    finish(live, { outcome: 'stopped', by: live.stopBy });
  }

  async function readKeys(keyApps) {
    const names = [...keyApps.keys()];
    if (!names.length) return {};
    const got = await api('keys.read', { names });
    const lacking = names.filter((name) => !got.values?.[name]);
    if (lacking.length) {
      await api('keys.request', { names: lacking, reason: '데스크톱 재생 시나리오가 비밀번호 칸에 넣는다' });
      throw new Error(`키가 없다: ${lacking.join(', ')} — 사람에게 입력을 청했다`);
    }
    return Object.fromEntries(names.map((name) => [name, { app: keyApps.get(name), value: got.values[name] }]));
  }

  return {
    links,
    async play({ scenario, scenarioId, images, worker, verify = false, only }) {
      const busy = active.get(worker.id);
      if (busy) throw new Error(`「${worker.name}」에서 이미 도는 재생이 있다: 「${busy.title}」 실행 ${busy.id}`);
      let ended;
      const done = new Promise((resolve) => { ended = resolve; });
      const live = { id: `r-${randomBytes(6).toString('hex')}`, title: scenario.title, secrets: [], grantIds: [], done, ended };
      active.set(worker.id, live);
      try {
        const scenes = only === undefined ? scenario.scenes : scenario.scenes.filter((s) => s.id === only);
        if (!scenes.length) throw new Error(`없는 장면이다: ${only}`);
        const skip = verify ? scenes.filter((s) => s.writes && !s.rewrite).map((s) => s.id) : [];
        const real = scenes.filter((s) => !skip.includes(s.id));
        const keyApps = new Map(real.flatMap((s) => keyNamesOf(s).map((name) => [name, s.app])));

        const needs = scenario.apps.map((app) => appNeed(worker, app));
        if (real.some((s) => s.writes)) needs.push(writesNeed(scenario, real, fingerprint(scenario, images)));
        for (const [name, app] of keyApps) needs.push(keyNeed(name, app));
        const asked = await grants.ensure(needs);
        if (asked.denied.length) return { status: 'denied', message: '사람이 허락하지 않았다. 다시 물으려면 grant_revoke 로 그 답을 지운다', decisions: asked.denied };
        if (asked.waiting.length) return { status: 'waiting_approval', message: '허락을 기다린다 — 사람이 답한 뒤 같은 동작을 다시 부른다', decisions: asked.waiting };
        live.grantIds = asked.granted;

        const keys = await readKeys(keyApps);
        live.secrets = Object.values(keys).map((k) => k.value);
        if (live.stopBy) throw new Error('시작하기 전에 멈췄다');
        if (!grants.has(live.grantIds)) throw new Error('시작하기 전에 허락을 거뒀다');

        live.skip = new Set(skip);
        live.secretScenes = new Set(real.filter((s) => keyNamesOf(s).length).map((s) => s.id));
        live.run = {
          id: live.id, scenarioId, title: scenario.title, kind: only === undefined ? 'play' : 'try', verify,
          worker: worker.id, workerName: worker.name, state: 'running', startedAt: new Date().toISOString(),
          scenes: scenes.map((s) => ({ scene: s.id, outcome: skip.includes(s.id) ? 'skipped' : 'pending' })),
        };
        store.saveRun(live.run);
        const encoded = Object.fromEntries(Object.entries(images).map(([name, data]) => [name, data.toString('base64')]));
        try {
          await links.request(worker.id, 'play', { run: live.id, scenario, images: encoded, skip, ...(only === undefined ? {} : { only }), keys });
        } catch (error) {
          finish(live, { outcome: 'failed', error: error.message });
          throw new Error(scrub({ secrets: Object.values(keys).map((k) => k.value) }, error.message));
        }
        return { status: 'started', run_id: live.id, skipped: skip };
      } finally {
        if (!live.run && active.get(worker.id) === live) active.delete(worker.id);
      }
    },

    /** 멈춤은 허락 없이 된다. 고르지 않으면 모두 멈춘다. */
    async stop({ runId, workerId, by = 'button' }) {
      const targets = [...active.entries()].filter(([worker, live]) => (!runId || live.id === runId) && (!workerId || worker === workerId));
      await Promise.all(targets.map(([, live]) => stopRun(live, by)));
      return targets.map(([, live]) => live.id);
    },

    async stopUsing(grantId) {
      const targets = [...active.values()].filter((live) => live.grantIds.includes(grantId));
      await Promise.all(targets.map((live) => stopRun(live, 'revoke')));
      return targets.map((live) => live.id);
    },

    running: () => [...active.entries()].map(([worker, live]) => ({ run_id: live.id, title: live.title, worker })),

    /** 앱이 다시 떴으면 통로도 코어도 없다 — 도는 채로 남은 기록을 닫는다. */
    recover() {
      for (const run of store.runs()) {
        if (run.state !== 'running') continue;
        Object.assign(run, { state: 'failed', error: '앱(하이브)이 다시 떠서 재생이 끊겼다', endedAt: new Date().toISOString() });
        store.saveRun(run);
        notify(run);
      }
    },
  };
}
