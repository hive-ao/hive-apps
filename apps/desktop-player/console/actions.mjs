/**
 * 앱 동작. 60초 안에 답해야 해서 재생은 실행 id 를 바로 돌려주고 끝은 play_status 와 notify 로 알린다.
 * 허락을 콘솔이 확인하는 동작은 읽기로 낸다 — 하이브의 쓰기 관문은 부를 때마다 물어 「처음 한 번」이 되지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appNeed, createGrants } from './grants.mjs';
import { createPlayer } from './player.mjs';
import { checkScenario, imageNames } from './scenario.mjs';
import { createStore, IMAGE_NAME } from './store.mjs';

const string = { type: 'string' };
const bool = { type: 'boolean' };
const object = { type: 'object' };
const worker = { type: 'string', description: 'PC 이름이나 id. 비우면 기본 PC' };

export function createActions({ api, dataDir, idleMs }) {
  const store = createStore(dataDir);
  const grants = createGrants({ store, api });
  const player = createPlayer({ api, store, grants, idleMs });
  player.recover();

  async function resolveWorker(wanted) {
    const { workers } = await api('workers.list', {});
    const found = wanted
      ? workers.find((w) => w.id === wanted || w.name === wanted)
      : (workers.find((w) => w.default) ?? workers.find((w) => w.main));
    if (!found) throw new Error(`없는 PC 다: ${wanted ?? '(기본)'} — ${workers.map((w) => w.name).join(', ')}`);
    return { id: found.id, name: found.name };
  }

  function mustScenario(id) {
    const scenario = store.scenario(id);
    if (!scenario) throw new Error(`없는 시나리오다: ${id}`);
    return scenario;
  }

  // 그림은 인자 → clip 으로 남긴 것 → 그 시나리오에 저장된 것의 순서로 찾는다.
  function resolveImages(scenario, given = {}, scenarioId) {
    return Object.fromEntries(imageNames(scenario.scenes).map((name) => {
      const data = given[name]
        ? Buffer.from(given[name], 'base64')
        : (store.clip(name) ?? (scenarioId ? store.scenarioImage(scenarioId, name) : undefined));
      if (!data) throw new Error(`그림이 없다: ${name} — clip 으로 먼저 남긴다`);
      return [name, data];
    }));
  }

  // 저장된 시나리오의 재생은 저장한 그림만 쓴다 — 나중에 남긴 같은 이름의 clip 이 끼어들지 않게.
  const savedImages = (id, scenario) => Object.fromEntries(imageNames(scenario.scenes).map((name) => {
    const data = store.scenarioImage(id, name);
    if (!data) throw new Error(`저장된 그림이 없다: ${name}`);
    return [name, data];
  }));

  async function looking({ app, worker: wanted }, cmd, args) {
    const target = await resolveWorker(wanted);
    const asked = await grants.ensure([appNeed(target, app)]);
    if (asked.denied.length) return { status: 'denied', decisions: asked.denied };
    if (asked.waiting.length) return { status: 'waiting_approval', message: '허락을 기다린다', decisions: asked.waiting };
    return { status: 'ok', result: await player.links.request(target.id, cmd, { apps: [app], app, ...args }) };
  }

  const summary = ({ scenes, ...run }) => run;

  return {
    guide: {
      description: '시나리오를 만들고 돌리는 법',
      run: () => ({ guide: readFileSync(new URL('./guide.md', import.meta.url), 'utf8') }),
    },
    scenario_list: {
      description: '저장된 시나리오 목록',
      run: () => ({
        scenarios: store.scenarioIds().map((id) => {
          const scenario = store.scenario(id);
          return scenario && { id, title: scenario.title, apps: scenario.apps, scenes: scenario.scenes.length };
        }).filter(Boolean),
      }),
    },
    scenario_get: {
      description: '시나리오 하나',
      properties: { id: string },
      required: ['id'],
      run: ({ id }) => ({ id, scenario: mustScenario(id), images: imageNames(mustScenario(id).scenes) }),
    },
    scenario_save: {
      description: '시나리오를 검사해 저장한다. id 를 주면 덮어쓴다. images 는 {이름: PNG base64}(clip 으로 남긴 것은 안 줘도 된다)',
      properties: { id: string, scenario: object, images: object },
      required: ['scenario'],
      run: ({ id, scenario, images }) => {
        if (id !== undefined) mustScenario(id);
        checkScenario(scenario);
        const saved = id ?? `s-${randomBytes(4).toString('hex')}`;
        store.saveScenario(saved, scenario, resolveImages(scenario, images, id));
        return { id: saved, title: scenario.title };
      },
    },
    scenario_delete: {
      description: '시나리오를 지운다',
      write: true,
      properties: { id: string },
      required: ['id'],
      run: ({ id }) => {
        mustScenario(id);
        const runs = store.runs().filter((run) => run.scenarioId === id);
        if (runs.some((run) => run.state === 'running')) throw new Error('재생 중인 시나리오는 지울 수 없다 — 먼저 멈춘다');
        store.deleteScenario(id);
        // 실행 기록의 화면 그림에는 사람의 내용이 담길 수 있어 함께 지운다.
        for (const run of runs) store.deleteRun(run.id);
        return { deleted: id };
      },
    },
    look: {
      description: '앱의 고른 창에서 접근성 이름과 보이는 글자를 읽는다. 메뉴는 menu=true 일 때만',
      properties: { app: string, window: string, menu: bool, worker },
      required: ['app'],
      run: (args) => looking(args, 'look', { window: args.window, menu: args.menu === true }),
    },
    clip: {
      description: '창의 작은 그림을 name 으로 남긴다. 대상 image:<name> 에 쓴다. rect 는 창 기준 {x,y,width,height}',
      properties: { app: string, window: string, rect: object, name: string, worker },
      required: ['app', 'rect', 'name'],
      run: async (args) => {
        if (!IMAGE_NAME.test(args.name)) throw new Error('name 은 글자·숫자·_·- 만 쓴다');
        const got = await looking(args, 'clip', { window: args.window, rect: args.rect });
        if (got.status !== 'ok') return got;
        const png = typeof got.result === 'string' ? got.result : got.result?.png;
        if (!png) throw new Error('코어가 그림을 돌려주지 않았다');
        return { status: 'ok', name: args.name, path: store.saveClip(args.name, Buffer.from(png, 'base64')) };
      },
    },
    scene_try: {
      description: '저장 전의 시나리오(또는 저장한 것)에서 장면 하나만 해 본다. 실행 id 를 바로 돌려준다',
      properties: { id: string, scenario: object, images: object, scene: string, worker },
      required: ['scene'],
      run: async ({ id, scenario, images, scene, worker: wanted }) => {
        const draft = scenario ?? mustScenario(id);
        checkScenario(draft);
        const found = scenario ? resolveImages(draft, images, id) : savedImages(id, draft);
        return player.play({ scenario: draft, scenarioId: id, images: found, worker: await resolveWorker(wanted), only: scene });
      },
    },
    play: {
      description: '저장한 시나리오를 재생한다. 실행 id 를 바로 돌려준다. verify=true 는 보내기·지우기 장면을 건너뛰는 검증 재생',
      properties: { id: string, verify: bool, worker },
      required: ['id'],
      run: async ({ id, verify, worker: wanted }) => {
        const scenario = checkScenario(mustScenario(id));
        return player.play({ scenario, scenarioId: id, images: savedImages(id, scenario), worker: await resolveWorker(wanted), verify: verify === true });
      },
    },
    play_status: {
      description: '실행 하나의 지금 상태(장면별 결과)',
      properties: { run_id: string },
      required: ['run_id'],
      run: ({ run_id: id }) => {
        const run = store.run(id);
        if (!run) throw new Error(`없는 실행이다: ${id}`);
        return { run_id: id, state: run.state, by: run.by, error: run.error, scenes: run.scenes.map(({ scene, outcome, error }) => ({ scene, outcome, error })) };
      },
    },
    run_list: {
      description: '최근 실행 기록',
      properties: { limit: { type: 'number' } },
      run: ({ limit = 20 }) => ({ runs: store.runs().sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit).map(summary) }),
    },
    run_get: {
      description: '실행 기록 하나(찾은 방법·읽은 글·화면 그림 경로 포함)',
      properties: { run_id: string },
      required: ['run_id'],
      run: ({ run_id: id }) => {
        const run = store.run(id);
        if (!run) throw new Error(`없는 실행이다: ${id}`);
        return run;
      },
    },
    stop: {
      description: '재생을 멈춘다. run_id 나 worker 를 주지 않으면 모두 멈춘다',
      properties: { run_id: string, worker },
      run: async ({ run_id: runId, worker: wanted }) => {
        const workerId = wanted ? (await resolveWorker(wanted)).id : undefined;
        return { stopped: await player.stop({ runId, workerId }) };
      },
    },
    status: {
      description: '그 PC 의 권한 두 개와 도는 재생, 기다리는 허락',
      properties: { worker },
      run: async ({ worker: wanted }) => {
        const target = await resolveWorker(wanted);
        const base = {
          worker: target,
          running: player.running(),
          waiting: grants.list().filter((g) => g.state === 'pending').map((g) => ({ grant_id: g.id, decision_id: g.decisionId, text: g.text })),
        };
        try {
          return { ...base, core: await player.links.request(target.id, 'status') };
        } catch (error) {
          return { ...base, core_error: error.message };
        }
      },
    },
    request_permission: {
      description: '그 PC 에 손쉬운 사용·화면 녹화 권한 안내를 띄운다(켜는 것은 사람)',
      properties: { which: { type: 'string', enum: ['accessibility', 'screen'] }, worker },
      required: ['which'],
      run: async ({ which, worker: wanted }) => ({ result: await player.links.request((await resolveWorker(wanted)).id, 'request', { which }) }),
    },
    grant_list: {
      description: '허락 목록(준 것·거절한 것·기다리는 것)',
      run: () => ({
        grants: grants.list().map(({ key, id, decisionId, ...rest }) => ({ grant_id: id, decision_id: decisionId, ...rest })),
      }),
    },
    grant_revoke: {
      description: '허락 하나를 거둔다(거절·기다림 기록도 지워 다시 묻게 한다). 그 허락으로 도는 재생은 멈춘다',
      properties: { grant_id: string },
      required: ['grant_id'],
      run: async ({ grant_id: id }) => {
        const grant = await grants.revoke(id);
        return { revoked: grant.id, stopped: await player.stopUsing(grant.id) };
      },
    },
    // 하이브가 부르는 콜백. 쓰기로 둔다 — 세션이 이 동작을 불러 허락을 지어내면 하이브가 사람에게 먼저 묻는다.
    on_decision: {
      description: '하이브가 결정의 답을 전한다(직접 부르지 않는다)',
      write: true,
      properties: { decision_id: string, answer: string },
      required: ['decision_id', 'answer'],
      run: ({ decision_id: id, answer }) => grants.answer(id, answer),
    },
  };
}
