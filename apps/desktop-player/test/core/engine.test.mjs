/**
 * 가짜 손으로 도는 코어 시험. 화면을 건드리지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, parseTarget } from '../../core/engine.mjs';

const APP = 'com.example.editor';
const SECRET = 'pa55-word-value';

function setup({ reply = {}, options = {} } = {}) {
  const calls = [];
  const sent = [];
  const defaults = {
    watch: () => ({}),
    halt: () => ({}),
    idle: () => ({ seconds: 10 }),
    find: () => ({ matches: [{ ref: 1, x: 10, y: 20, pressable: true }] }),
    focus: () => ({ front: APP, secure: true }),
    focus_ref: () => ({ focused: true }),
    capture: () => ({ png: 'UE5H' }),
    status: () => ({ accessibility: true, screen: true, reasons: [] }),
  };
  const hand = {
    async send(cmd, args) {
      calls.push({ cmd, ...args });
      return (reply[cmd] ?? defaults[cmd] ?? (() => ({})))(args ?? {}, calls);
    },
  };
  const engine = createEngine({
    hand,
    send: (message) => sent.push(message),
    options: { findMs: 30, expectMs: 30, pollMs: 5, idleMs: 200, ...options },
  });
  let serial = 0;
  const call = async (cmd, args) => {
    const id = (serial += 1);
    await engine.receive({ id, cmd, ...args });
    return sent.find((m) => m.id === id);
  };
  const done = async () => {
    for (let i = 0; i < 400; i += 1) {
      const found = sent.find((m) => m.event === 'done');
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('done 이 오지 않았다');
  };
  const play = async (scenes, extra = {}) => {
    const answer = await call('play', { run: 'r1', scenario: { title: '시험', apps: [APP], scenes }, images: {}, skip: [], keys: {}, ...extra });
    assert.equal(answer.ok, true, answer.error);
  };
  return {
    engine, calls, sent, call, play, done,
    scenes: () => sent.filter((m) => m.event === 'scene'),
    commands: () => calls.map((c) => c.cmd),
  };
}

const scene = (id, steps, extra = {}) => ({ id, app: APP, do: steps, ...extra });
const click = { do: 'click', target: 'name:확인' };

test('대상 글을 나눈다', () => {
  assert.deepEqual(parseTarget('role:AXButton[확인]'), { by: 'role', role: 'AXButton', value: '확인' });
  assert.deepEqual(parseTarget('text:a:b'), { by: 'text', value: 'a:b' });
  assert.throws(() => parseTarget('10,20'));
});

test('장면이 통과하면 그림과 찾은 방법을 싣는다', async () => {
  const t = setup();
  await t.play([scene('a', [click])]);
  assert.equal((await t.done()).outcome, 'passed');
  assert.deepEqual(t.scenes(), [{ event: 'scene', scene: 'a', outcome: 'passed', found: 'name:확인', shot: 'UE5H', run: 'r1' }]);
});

test('apps 밖의 앱은 거절한다', async () => {
  const t = setup();
  await t.play([{ id: 'a', app: 'com.other', do: [click] }]);
  assert.equal((await t.done()).outcome, 'failed');
  assert.ok(!t.commands().includes('find'));
  assert.equal((await t.call('look', { apps: [APP], app: 'com.other' })).ok, false);
  assert.equal((await t.call('clip', { apps: [APP], app: 'com.other', rect: {} })).ok, false);
});

for (const [name, matches] of [['못 찾으면', []], ['둘 이상이 맞으면', [{ ref: 1 }, { ref: 2 }]]]) {
  test(`${name} 누르지 않고 그 장면에서 실패한다`, async () => {
    const t = setup({ reply: { find: () => ({ matches }) } });
    await t.play([scene('a', [click]), scene('b', [click])]);
    assert.equal((await t.done()).outcome, 'failed');
    assert.ok(!t.commands().includes('press_ref') && !t.commands().includes('click'));
    assert.deepEqual(t.scenes().map((s) => [s.scene, s.outcome]), [['a', 'failed']]);
  });
}

test('대상은 앞에 적은 것부터 찾고 누를 수 없으면 마우스로 누른다', async () => {
  const t = setup({ reply: { find: ({ by }) => ({ matches: by === 'text' ? [{ x: 1, y: 2 }] : [] }) } });
  await t.play([scene('a', [{ do: 'click', target: ['name:확인', 'text:확인'] }])]);
  assert.equal((await t.done()).outcome, 'passed');
  const pressed = t.calls.find((c) => c.cmd === 'click');
  assert.deepEqual([pressed.x, pressed.y, pressed.app, pressed.apps], [1, 2, APP, [APP]]);
});

test('expect 는 있어야 할 것과 없어야 할 것을 본다', async () => {
  const find = ({ value }) => ({ matches: value === '있음' ? [{ ref: 1 }] : [] });
  const good = setup({ reply: { find } });
  await good.play([scene('a', [], { expect: ['text:있음', '!text:없음'] })]);
  assert.equal((await good.done()).outcome, 'passed');
  const bad = setup({ reply: { find } });
  await bad.play([scene('a', [], { expect: ['!text:있음'] })]);
  assert.match((await bad.done()).error, /!text:있음/);
});

test('도는 동안 두 번째 play 는 busy 로 거절한다', async () => {
  const t = setup();
  await t.play([scene('a', [{ do: 'wait', seconds: 0.2 }])]);
  const second = await t.call('play', { run: 'r2', scenario: { title: 'x', apps: [APP], scenes: [scene('a', [click])] } });
  assert.equal(second.ok, false);
  assert.match(second.error, /^busy/);
  assert.equal((await t.done()).run, 'r1');
});

for (const [by, stop] of [['button', (t) => t.call('stop', { run: 'r1' })], ['esc', (t) => t.engine.escape()]]) {
  test(`${by} 는 다음 동작 전에 멈추고 by 를 남긴다 — 통로에 새 줄이 없어도`, async () => {
    let t;
    // 첫 누르기가 도는 중에 멈춘다.
    t = setup({ reply: { press_ref: async () => { await stop(t); return {}; } } });
    await t.play([scene('a', [click, { do: 'shortcut', keys: 'cmd+s' }]), scene('b', [click])]);
    const done = await t.done();
    assert.deepEqual([done.outcome, done.by], ['stopped', by]);
    assert.ok(!t.commands().includes('shortcut'));
    assert.equal(t.commands().filter((c) => c === 'press_ref').length, 1);
    assert.ok(t.commands().includes('halt'));
  });
}

test('사람 입력이 있으면 마우스·키보드 장면이 기다린다', async () => {
  let asked = 0;
  const t = setup({ reply: { idle: () => ({ seconds: (asked += 1) < 4 ? 0 : 10 }) } });
  await t.play([scene('a', [{ do: 'shortcut', keys: 'cmd+s' }])]);
  assert.equal((await t.done()).outcome, 'passed');
  const order = t.commands();
  assert.equal(order.slice(0, order.indexOf('shortcut')).filter((c) => c === 'idle').length, 4);
});

test('누를 수 있는 것은 사람이 쓰는 중에도 누른다', async () => {
  const t = setup({ reply: { idle: () => ({ seconds: 0 }) } });
  await t.play([scene('a', [click])]);
  assert.equal((await t.done()).outcome, 'passed');
  assert.ok(!t.commands().includes('idle'));
});

test('skip 과 only 를 지킨다', async () => {
  const t = setup();
  await t.play([scene('a', [click]), scene('b', [click])], { skip: ['a'] });
  await t.done();
  assert.deepEqual(t.scenes().map((s) => [s.scene, s.outcome]), [['a', 'skipped'], ['b', 'passed']]);
  const only = setup();
  await only.play([scene('a', [click]), scene('b', [click])], { only: 'b' });
  await only.done();
  assert.deepEqual(only.scenes().map((s) => s.scene), ['b']);
});

const keyScene = scene('login', [{ do: 'key', keyName: 'DESKTOP_PASS' }]);
const keys = { keys: { DESKTOP_PASS: { app: APP, value: SECRET } } };

test('키 값은 어디에도 나가지 않고 그 장면은 찍지 않는다', async () => {
  // 손의 오류 글에 값이 섞여 와도 지운다.
  for (const reply of [{}, { key: () => { throw new Error(`못 넣었다 ${SECRET}`); } }]) {
    const t = setup({ reply });
    await t.play([keyScene], keys);
    await t.done();
    assert.ok(!JSON.stringify(t.sent).includes(SECRET));
    assert.ok(!t.commands().includes('capture'));
    assert.equal(t.calls.find((c) => c.cmd === 'key').value, SECRET);
  }
});

for (const [name, focus] of [['앞 창이 그 키의 앱이 아니면', { front: 'com.other', secure: true }], ['초점이 비밀번호 칸이 아니면', { front: APP, secure: false }]]) {
  test(`${name} 키를 넣지 않고 실패한다`, async () => {
    const t = setup({ reply: { focus: () => focus } });
    await t.play([keyScene], keys);
    assert.equal((await t.done()).outcome, 'failed');
    assert.ok(!t.commands().includes('key'));
  });
}

test('키의 앱과 장면의 앱이 다르면 넣지 않는다', async () => {
  const t = setup();
  await t.play([keyScene], { keys: { DESKTOP_PASS: { app: 'com.other', value: SECRET } } });
  assert.equal((await t.done()).outcome, 'failed');
  assert.ok(!t.commands().includes('key'));
});

test('손이 끊기면 실패로 끝나고 다음 재생을 받는다', async () => {
  const t = setup({ reply: { find: () => { throw new Error('손이 끝났다'); } } });
  await t.play([scene('a', [click])]);
  assert.equal((await t.done()).outcome, 'failed');
  assert.equal((await t.call('status')).result.running, null);
});
