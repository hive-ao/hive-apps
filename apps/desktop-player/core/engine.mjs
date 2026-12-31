/**
 * 재생 엔진. 장면 차례, 대상 찾는 순서, expect 판정, 멈춤을 맡고 화면은 손에게 시킨다(설계 3절·4절).
 * 코어는 허락을 모른다. 키 값은 메모리에만 두고 나가는 글에서 지운다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
const DEFAULTS = {
  findMs: 5000, // 대상이 나타나기를 기다리는 시간
  expectMs: 5000,
  pollMs: 250,
  idleSeconds: 1.5, // 사람 입력이 이만큼 없어야 마우스·키보드를 쓴다
  idleMs: 60_000,
  keySceneMs: 30_000, // 비밀번호 칸이 열리면 Esc 가 안 들릴 수 있어 짧게 끊는다
};

class Halted extends Error {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const list = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

export function parseTarget(target) {
  const role = /^role:([A-Za-z]+)(?:\[(.+)\])?$/s.exec(target);
  if (role) return { by: 'role', role: role[1], ...(role[2] === undefined ? {} : { value: role[2] }) };
  const other = /^(name|text|image):(.+)$/s.exec(target);
  if (!other) throw new Error(`모르는 대상이다: ${target}`);
  return { by: other[1], value: other[2] };
}

export function createEngine({ hand, send, options = {} }) {
  const settings = { ...DEFAULTS, ...options };
  let playing;

  const scrub = (secrets, value) => {
    if (typeof value === 'string') return secrets.reduce((text, secret) => text.split(secret).join('***'), value);
    if (Array.isArray(value)) return value.map((v) => scrub(secrets, v));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(secrets, v)]));
    return value;
  };

  function halt(by) {
    if (!playing || playing.by) return;
    playing.by = by;
    hand.send('halt').catch(() => {});
  }

  function check(run) {
    if (run.by) throw new Halted();
    if (run.deadline && Date.now() > run.deadline) throw new Error('장면의 시간 상한이 지났다');
  }

  /** 손에게 시키는 모든 일은 이것을 거친다 — 멈춘 뒤에는 다음 동작을 보내지 않는다. */
  async function ask(run, cmd, args = {}) {
    check(run);
    const result = await hand.send(cmd, { apps: run.scenario.apps, ...args });
    check(run);
    return result;
  }

  async function poll(run, ms, probe) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() >= end) return undefined;
      await sleep(settings.pollMs);
      check(run);
    }
  }

  const where = (scene) => ({ app: scene.app, ...(scene.window === undefined ? {} : { window: scene.window }) });

  async function matches(run, scene, target) {
    const wanted = parseTarget(target);
    if (wanted.by === 'image') {
      const png = run.images[wanted.value];
      if (!png) throw new Error(`그림이 없다: ${wanted.value}`);
      wanted.png = png;
    }
    return (await ask(run, 'find', { ...where(scene), ...wanted })).matches;
  }

  /** 앞에 적은 대상부터 찾는다. 둘 이상이 맞으면 고르지 않고 실패한다. */
  async function locate(run, scene, targets, ms = settings.findMs) {
    const found = await poll(run, ms, async () => {
      for (const target of list(targets)) {
        const got = await matches(run, scene, target);
        if (got.length > 1) throw new Error(`「${target}」에 맞는 것이 여럿이라 가릴 수 없다`);
        if (got.length === 1) return { ...got[0], target };
      }
      return undefined;
    });
    if (!found) throw new Error(`대상을 못 찾았다: ${list(targets).join(', ')}`);
    run.found = found.target;
    return found;
  }

  const place = (match) => {
    if (match.x === undefined) throw new Error(`「${match.target}」의 화면 자리를 알 수 없다`);
    return { x: match.x, y: match.y };
  };

  /** 사람이 마우스·키보드를 쓰는 동안은 기다린다. */
  async function yieldToHuman(run) {
    const idle = await poll(run, settings.idleMs, async () => ((await ask(run, 'idle')).seconds >= settings.idleSeconds ? true : undefined));
    if (!idle) throw new Error('사람의 입력이 멎지 않아 마우스·키보드를 쓰지 못했다');
  }

  async function focusTarget(run, scene, step) {
    if (step.target === undefined) return;
    const match = await locate(run, scene, step.target);
    if (match.ref !== undefined && (await ask(run, 'focus_ref', { ...where(scene), ref: match.ref })).focused) return;
    await yieldToHuman(run);
    await ask(run, 'click', { ...where(scene), ...place(match), count: 1, button: 'left' });
  }

  const STEPS = {
    async open(run, scene) {
      await yieldToHuman(run);
      await ask(run, 'open', { app: scene.app });
    },
    async window(run, scene, step) {
      await yieldToHuman(run);
      await ask(run, 'window', { app: scene.app, window: step.value ?? scene.window });
    },
    async click(run, scene, step) {
      const match = await locate(run, scene, step.target);
      // 누를 수 있는 것은 마우스를 뺏지 않고 누른다.
      if (match.pressable && match.ref !== undefined) return ask(run, 'press_ref', { ...where(scene), ref: match.ref });
      await yieldToHuman(run);
      return ask(run, 'click', { ...where(scene), ...place(match), count: 1, button: 'left' });
    },
    async double_click(run, scene, step) {
      const match = await locate(run, scene, step.target);
      await yieldToHuman(run);
      await ask(run, 'click', { ...where(scene), ...place(match), count: 2, button: 'left' });
    },
    async right_click(run, scene, step) {
      const match = await locate(run, scene, step.target);
      await yieldToHuman(run);
      await ask(run, 'click', { ...where(scene), ...place(match), count: 1, button: 'right' });
    },
    async drag(run, scene, step) {
      const from = place(await locate(run, scene, step.target));
      const to = place(await locate(run, scene, step.to));
      await yieldToHuman(run);
      await ask(run, 'drag', { ...where(scene), ...from, to_x: to.x, to_y: to.y });
    },
    async scroll(run, scene, step) {
      const at = step.target === undefined ? {} : place(await locate(run, scene, step.target));
      await yieldToHuman(run);
      await ask(run, 'scroll', { ...where(scene), ...at, dx: Math.round(step.dx ?? 0), dy: Math.round(step.dy ?? (step.dx ? 0 : 5)) });
    },
    async type(run, scene, step) {
      await focusTarget(run, scene, step);
      await yieldToHuman(run);
      await ask(run, 'type', { ...where(scene), text: step.value });
    },
    async shortcut(run, scene, step) {
      await yieldToHuman(run);
      await ask(run, 'shortcut', { ...where(scene), keys: step.keys });
    },
    async wait(run, scene, step) {
      if (step.target !== undefined) return locate(run, scene, step.target, Math.min(step.seconds ?? 10, 60) * 1000);
      const end = Date.now() + Math.min(Math.max(step.seconds ?? 1, 0), 60) * 1000;
      while (Date.now() < end) {
        await sleep(Math.min(settings.pollMs, end - Date.now()));
        check(run);
      }
      return undefined;
    },
    async read(run, scene, step) {
      if (step.target === undefined) {
        run.texts.push(...(await ask(run, 'read', where(scene))).texts);
        return;
      }
      const match = await locate(run, scene, step.target);
      // 글자나 그림으로 찾은 것은 읽을 요소가 없다.
      if (match.ref === undefined) {
        const { by, value } = parseTarget(match.target);
        if (by !== 'text') throw new Error('그림으로 찾은 대상은 읽을 수 없다');
        run.texts.push(value);
        return;
      }
      run.texts.push(...(await ask(run, 'read', { ...where(scene), ref: match.ref })).texts);
    },
    async key(run, scene, step) {
      const key = run.keys[step.keyName];
      if (!key) throw new Error(`키가 없다: ${step.keyName}`);
      if (key.app !== scene.app) throw new Error(`키 ${step.keyName} 는 ${key.app} 의 것이다`);
      await focusTarget(run, scene, step);
      await yieldToHuman(run);
      const focus = await ask(run, 'focus');
      if (focus.front !== key.app) throw new Error('앞 창이 그 키의 앱이 아니다');
      if (!focus.secure) throw new Error('초점이 비밀번호 칸이 아니다');
      await ask(run, 'key', { ...where(scene), value: key.value });
    },
  };

  async function expectation(run, scene) {
    const wanted = scene.expect ?? [];
    let missing = [];
    const met = await poll(run, settings.expectMs, async () => {
      missing = [];
      for (const entry of wanted) {
        const absent = entry.startsWith('!');
        const count = (await matches(run, scene, absent ? entry.slice(1) : entry)).length;
        if (absent ? count > 0 : count === 0) missing.push(entry);
      }
      return missing.length ? undefined : true;
    });
    if (!met) throw new Error(`기대한 화면이 아니다: ${missing.join(', ')}`);
  }

  async function playScene(run, scene) {
    if (!run.scenario.apps.includes(scene.app)) throw new Error(`${scene.app} 는 apps 밖의 앱이다`);
    for (const step of scene.do ?? []) {
      if (!Object.hasOwn(STEPS, step.do)) throw new Error(`모르는 동작이다: ${step.do}`);
      check(run);
      await STEPS[step.do](run, scene, step);
    }
    await expectation(run, scene);
  }

  async function perform(run, scenes) {
    const emit = (message) => send(scrub(run.secrets, { ...message, run: run.id }));
    let outcome = 'passed';
    let error;
    try {
      await hand.send('watch', { on: true });
      for (const scene of scenes) {
        check(run);
        if (run.skip.has(scene.id)) {
          emit({ event: 'scene', scene: scene.id, outcome: 'skipped' });
          continue;
        }
        const secret = (scene.do ?? []).some((step) => step.do === 'key');
        run.found = undefined;
        run.texts = [];
        run.deadline = secret ? Date.now() + settings.keySceneMs : undefined;
        let failure;
        try {
          await playScene(run, scene);
        } catch (caught) {
          // 멈춤 때문에 손이 낸 오류는 실패가 아니다.
          if (run.by || caught instanceof Halted) throw new Halted();
          failure = caught.message;
        }
        run.deadline = undefined;
        const result = { event: 'scene', scene: scene.id, outcome: failure ? 'failed' : 'passed' };
        if (failure) result.error = failure;
        if (run.found) result.found = run.found;
        if (run.texts.length) result.texts = run.texts;
        // 값을 넣는 장면은 화면을 찍지 않는다.
        if (!secret) {
          try {
            result.shot = (await hand.send('capture', { apps: run.scenario.apps, ...where(scene) })).png;
          } catch {
            // 창이 닫혔거나 권한이 없으면 그림 없이 남긴다.
          }
        }
        emit(result);
        if (failure) {
          outcome = 'failed';
          error = `${scene.id}: ${failure}`;
          break;
        }
      }
      check(run);
    } catch (caught) {
      if (run.by || caught instanceof Halted) outcome = 'stopped';
      else {
        outcome = 'failed';
        error = caught.message;
      }
    }
    await hand.send('watch', { on: false }).catch(() => {});
    playing = undefined;
    emit({ event: 'done', outcome, ...(outcome === 'stopped' ? { by: run.by } : {}), ...(error ? { error } : {}) });
  }

  const COMMANDS = {
    async status() {
      const running = playing ? { run: playing.id, title: playing.scenario.title } : null;
      return { ...(await hand.send('status')), running };
    },
    request: ({ which }) => hand.send('request', { which }),
    look: ({ apps, app, window, menu }) => inApps(apps, app, 'look', { window, menu }),
    clip: ({ apps, app, window, rect }) => inApps(apps, app, 'clip', { window, rect }),
    play({ run, scenario, images = {}, skip = [], only, keys = {} }) {
      if (playing) throw new Error(`busy: 이미 도는 재생이 있다: 「${playing.scenario.title}」 실행 ${playing.id}`);
      const scenes = only === undefined ? scenario.scenes : scenario.scenes.filter((s) => s.id === only);
      if (!scenes.length) throw new Error(`없는 장면이다: ${only}`);
      const current = {
        id: run, scenario, images, keys, skip: new Set(skip), texts: [],
        secrets: Object.values(keys).map((k) => k.value).filter(Boolean),
      };
      playing = current;
      // 받았다는 답이 첫 소식보다 먼저 나간다.
      setImmediate(() => perform(current, scenes));
      return { accepted: true };
    },
    stop({ run }) {
      if (!playing || playing.id !== run) return { stopped: false };
      halt('button');
      return { stopped: true };
    },
  };

  function inApps(apps, app, cmd, args) {
    if (!Array.isArray(apps) || !apps.includes(app)) throw new Error(`${app} 는 apps 밖의 앱이다`);
    return hand.send(cmd, { apps, app, ...Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) });
  }

  return {
    /** 콘솔이 보낸 한 줄. 답은 send 로 나간다. */
    async receive({ id, cmd, ...args }) {
      try {
        if (!Object.hasOwn(COMMANDS, cmd)) throw new Error('모르는 명령이다');
        send({ id, ok: true, result: await COMMANDS[cmd](args) });
      } catch (error) {
        send({ id, ok: false, error: error.message });
      }
    },
    escape: () => halt('esc'),
    close: () => halt('button'),
  };
}
