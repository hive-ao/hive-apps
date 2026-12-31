/**
 * 콘솔의 완료 기준. 가짜 코어와 가짜 앱 API 로 잰다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fakeHive, PNG, until } from './fake.mjs';

const EDITOR = 'com.apple.TextEdit';
const MAIL = 'com.apple.mail';

const note = () => ({
  title: '메모 저장',
  apps: [EDITOR],
  scenes: [{ id: 'write', app: EDITOR, do: [{ do: 'type', target: 'role:AXTextArea', value: '안녕' }], expect: ['text:안녕'] }],
});

const mail = () => ({
  title: '보고 보내기',
  apps: [MAIL, EDITOR],
  scenes: [
    { id: 'write', app: MAIL, do: [{ do: 'type', target: 'name:본문', value: '보고' }] },
    { id: 'send', caption: '보낸다', app: MAIL, do: [{ do: 'click', target: ['name:보내기', 'image:plane'] }], writes: { kind: 'send', to: '팀' } },
    { id: 'clean', app: EDITOR, do: [{ do: 'click', target: 'name:삭제' }], writes: { kind: 'delete', to: '초안' }, rewrite: true },
  ],
});

async function setup(t) {
  const hive = await fakeHive(t);
  const app = hive.console();
  const save = async (scenario, extra = {}) => (await app.call('scenario_save', { scenario, ...extra })).id;
  const status = (id) => app.call('play_status', { run_id: id });
  const done = (worker, run, outcome = 'passed', more = {}) => hive.emit(worker, { event: 'done', run, outcome, ...more });
  const ended = (id) => until(async () => (await status(id)).state !== 'running' && status(id), '재생 끝');
  return { hive, app, save, status, done, ended };
}

const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

test('읽기 표시와 쓰기 표시: 콜백과 삭제만 쓰기다', async (t) => {
  const { app } = await setup(t);
  const { tools } = await app.rpc('tools/list');
  assert.deepEqual(tools.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name).sort(), ['on_decision', 'scenario_delete']);
  const manifest = JSON.parse(readFileSync(new URL('../../hive-app.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.actions_write.sort(), ['on_decision', 'scenario_delete']);
});

test('저장 검사: writes 없는 보내기·지우기, 좌표, 적어 넣은 키 값, apps 밖의 앱', async (t) => {
  const { app } = await setup(t);
  const save = (scene) => app.call('scenario_save', { scenario: { title: 't', apps: [EDITOR], scenes: [{ id: 'a', app: EDITOR, ...scene }] } });
  for (const name of ['name:보내기', 'text:전송', 'name:삭제', 'name:Send', 'role:AXButton[Delete]']) {
    await assert.rejects(save({ do: [{ do: 'click', target: name }] }), /writes/);
  }
  await assert.rejects(save({ do: [{ do: 'click', target: '100,200' }] }), /좌표/);
  await assert.rejects(save({ do: [{ do: 'key', keyName: 'DESKTOP_PW', value: 'x' }] }), /키 값/);
  await assert.rejects(save({ app: MAIL, do: [{ do: 'open' }] }), /apps/);
  await assert.rejects(save({ do: [{ do: 'open' }], write: { kind: 'send', to: 'x' } }), /모르는 칸/);
  await assert.rejects(save({ do: [{ do: 'click', target: 'image:none' }] }), /그림이 없다/);
});

test('저장 검사: scroll 의 dx·dy, wait 의 seconds, window 의 value', async (t) => {
  const { app } = await setup(t);
  const save = (step) => app.call('scenario_save', { scenario: { title: 't', apps: [EDITOR], scenes: [{ id: 'a', app: EDITOR, do: [step] }] } });
  for (const seconds of ['3', 0, -1, 61, null]) await assert.rejects(save({ do: 'wait', seconds }), /seconds/);
  await assert.rejects(save({ do: 'scroll', dx: '1' }), /dx/);
  await assert.rejects(save({ do: 'scroll', dy: '5' }), /dy/);
  for (const value of ['', '  ', 3]) await assert.rejects(save({ do: 'window', value }), /value/);
  for (const step of [
    { do: 'scroll' }, { do: 'scroll', dx: -2, dy: 1.5 }, { do: 'wait' }, { do: 'wait', seconds: 0.5 },
    { do: 'wait', target: 'text:완료', seconds: 60 }, { do: 'window' }, { do: 'window', value: '메모' },
  ]) await assert.doesNotReject(save(step));
});

test('앱 동작만으로 만들어 재생한다: look → clip → scene_try → save → play', async (t) => {
  const { hive, app, save, done, ended } = await setup(t);
  hive.reply = (command) => (command.cmd === 'clip' ? { result: { png: PNG } } : undefined);
  assert.equal((await app.allowed('look', { app: EDITOR })).status, 'ok');
  assert.equal((await app.call('clip', { app: EDITOR, name: 'box', rect: { x: 0, y: 0, width: 1, height: 1 } })).status, 'ok');
  const scenario = { title: '상자', apps: [EDITOR], scenes: [{ id: 'press', app: EDITOR, do: [{ do: 'click', target: 'image:box' }] }] };
  const tried = await app.call('scene_try', { scenario, scene: 'press' });
  assert.equal(tried.status, 'started');
  assert.equal(hive.plays()[0].only, 'press');
  assert.equal(hive.plays()[0].images.box, PNG);
  done('w1', tried.run_id);
  await ended(tried.run_id);

  const id = await save(scenario);
  const played = await app.call('play', { id });
  hive.emit('w1', { event: 'scene', run: played.run_id, scene: 'press', outcome: 'passed', found: 'image:box', shot: PNG });
  done('w1', played.run_id);
  assert.equal((await ended(played.run_id)).state, 'passed');
  const record = await app.call('run_get', { run_id: played.run_id });
  assert.equal(record.scenes[0].found, 'image:box');
  assert.equal(readFileSync(record.scenes[0].shot, 'utf8'), 'fake-png');
  assert.equal((await app.call('run_list')).runs.length, 2);
  await until(() => hive.notifications.length === 2, '알림');
});

test('허락 전에는 play 가 코어에 가지 않고, 같은 것을 두 번 묻지 않는다', async (t) => {
  const { hive, app, save } = await setup(t);
  const id = await save(note());
  const first = await app.call('play', { id });
  assert.equal(first.status, 'waiting_approval');
  assert.match(hive.decisions[0].text, /보내기 표시가 빠진 장면은 가려내지 못할 수 있다/);
  assert.equal((await app.call('play', { id })).decisions[0].decision_id, first.decisions[0].decision_id);
  assert.equal(hive.decisions.length, 1);
  assert.equal(hive.plays().length, 0);
});

test('「안 한다」와 답 없이 닫힌 결정은 허락이 아니다', async (t) => {
  const { hive, app, save } = await setup(t);
  const id = await save(note());
  await app.answer(await app.call('play', { id }), '답 없음 — 사람의 답 없이 닫혔다');
  const again = await app.call('play', { id });
  assert.equal(again.status, 'waiting_approval');
  assert.equal(hive.decisions.length, 2);
  await app.answer(again, '안 한다');
  assert.equal((await app.call('play', { id })).status, 'denied');
  assert.equal(hive.decisions.length, 2);
  assert.equal(hive.plays().length, 0);
});

test('내용·받는 사람·대상 앱·그림 가운데 하나만 바뀌어도 다시 묻는다', async (t) => {
  const { app, save, done, ended } = await setup(t);
  const images = { plane: PNG };
  const id = await save(mail(), { images });
  const first = await app.allowed('play', { id });
  assert.equal(first.status, 'started');
  done('w1', first.run_id);
  await ended(first.run_id);

  const changes = {
    content: (s) => { s.scenes[0].do[0].value = '다른 보고'; },
    recipient: (s) => { s.scenes[1].writes.to = '전체'; },
    target: (s) => { s.scenes[1].app = EDITOR; },
    image: () => {},
  };
  for (const [name, change] of Object.entries(changes)) {
    const scenario = mail();
    change(scenario);
    await save(scenario, { id, images: name === 'image' ? { plane: Buffer.from('other').toString('base64') } : images });
    const asked = await app.call('play', { id });
    assert.equal(asked.status, 'waiting_approval', name);
    assert.deepEqual(asked.decisions.map((d) => d.kind), ['writes'], name);
  }

  // 설명만 바꾼 것은 다시 묻지 않는다.
  const renamed = mail();
  renamed.scenes[1].caption = '팀에 보낸다';
  await save(renamed, { id, images });
  assert.equal((await app.call('play', { id })).status, 'started');
});

test('검증 재생은 writes 장면을 건너뛰고, rewrite 장면만 실제로 한다', async (t) => {
  const { hive, app, save, done, ended } = await setup(t);
  const plain = mail();
  plain.scenes.pop();
  const id = await save(plain, { images: { plane: PNG } });
  const asked = await app.call('play', { id, verify: true });
  assert.deepEqual(asked.decisions.map((d) => d.kind), ['app', 'app']);
  await app.answer(asked);
  const played = await app.call('play', { id, verify: true });
  assert.deepEqual(hive.plays()[0].skip, ['send']);
  done('w1', played.run_id);
  assert.equal((await ended(played.run_id)).scenes.find((s) => s.scene === 'send').outcome, 'skipped');

  const withRewrite = await save(mail(), { images: { plane: PNG } });
  const rewrite = await app.call('play', { id: withRewrite, verify: true });
  assert.deepEqual(rewrite.decisions.map((d) => d.kind), ['writes'], 'rewrite 장면은 실제로 지우므로 허락이 있어야 한다');
  await app.answer(rewrite);
  await app.call('play', { id: withRewrite, verify: true });
  assert.deepEqual(hive.plays()[1].skip, ['send']);
});

test('키 값은 play 에만 실리고 앱 데이터·오류 글 어디에도 남지 않는다', async (t) => {
  const { hive, app, save, done, ended } = await setup(t);
  const secret = 'S3cret-값-9f2c';
  const scenario = {
    title: '로그인',
    apps: [EDITOR],
    scenes: [
      { id: 'login', app: EDITOR, do: [{ do: 'key', target: 'role:AXTextField', keyName: 'DESKTOP_PW' }] },
      { id: 'after', app: EDITOR, expect: ['text:환영'] },
    ],
  };
  const id = await save(scenario);
  const asked = await app.call('play', { id, verify: true });
  assert.deepEqual(asked.decisions.map((d) => d.kind), ['app', 'key']);
  await app.answer(asked);
  await assert.rejects(app.call('play', { id }), /키가 없다/);
  assert.deepEqual(hive.keyRequests[0].names, ['DESKTOP_PW']);

  hive.keys.DESKTOP_PW = secret;
  hive.reply = (command) => (command.cmd === 'play' ? { ok: false, error: `못 넣었다: ${secret}` } : undefined);
  await assert.rejects(app.call('play', { id }), (error) => !error.message.includes(secret));
  hive.reply = () => undefined;
  const played = await app.call('play', { id });
  assert.deepEqual(hive.plays().at(-1).keys, { DESKTOP_PW: { app: EDITOR, value: secret } });
  hive.emit('w1', { event: 'scene', run: played.run_id, scene: 'login', outcome: 'failed', error: `값 ${secret}`, shot: PNG });
  hive.emit('w1', { event: 'scene', run: played.run_id, scene: 'after', outcome: 'passed', texts: [`보이는 글 ${secret}`] });
  done('w1', played.run_id, 'failed', { error: secret });
  await ended(played.run_id);
  const record = await app.call('run_get', { run_id: played.run_id });
  assert.equal(record.scenes[0].shot, undefined);
  await until(() => hive.notifications.length === 2, '알림');
  assert.ok(!JSON.stringify([record, hive.notifications, hive.decisions]).includes(secret));
  for (const file of files(hive.dataDir)) assert.ok(!readFileSync(file).includes(secret), file);
});

test('같은 PC 에서 두 번째 play 는 도는 것을 알리며 거절하고, 다른 PC 는 된다', async (t) => {
  const { hive, app, save } = await setup(t);
  const id = await save(note());
  const first = await app.allowed('play', { id });
  await assert.rejects(app.call('play', { id }), new RegExp(`메모 저장.*${first.run_id}`));
  const other = await app.allowed('play', { id, worker: '서브' });
  assert.equal(other.status, 'started');
  assert.deepEqual(hive.plays().map((p) => p.worker), ['w1', 'w2']);
});

test('stop 은 허락 없이 되고 단추와 Esc 가 갈려 남는다', async (t) => {
  const { app, save, done, ended } = await setup(t);
  const id = await save(note());
  const first = await app.allowed('play', { id });
  assert.deepEqual((await app.call('stop', { run_id: first.run_id })).stopped, [first.run_id]);
  assert.equal((await app.call('play_status', { run_id: first.run_id })).by, 'button');
  const second = await app.call('play', { id });
  done('w1', second.run_id, 'stopped', { by: 'esc' });
  assert.equal((await ended(second.run_id)).by, 'esc');
});

test('거두면 그 허락으로 도는 재생이 멈추고, 그 허락만 다시 묻는다', async (t) => {
  const { app, save } = await setup(t);
  const id = await save(note());
  const first = await app.allowed('play', { id });
  const other = await app.allowed('play', { id, worker: '서브' });
  const { grants } = await app.call('grant_list');
  const target = grants.find((g) => g.worker === 'w1');
  assert.deepEqual((await app.call('grant_revoke', { grant_id: target.grant_id })).stopped, [first.run_id]);
  assert.equal((await app.call('play_status', { run_id: first.run_id })).by, 'revoke');
  assert.equal((await app.call('play_status', { run_id: other.run_id })).state, 'running');
  assert.equal((await app.call('play', { id })).status, 'waiting_approval');
  assert.equal((await app.call('grant_list')).grants.find((g) => g.worker === 'w2').state, 'granted');
});

test('통로가 끊기거나 앱이 다시 뜨면 실행이 도는 채로 남지 않는다', async (t) => {
  const { hive, app, save, ended } = await setup(t);
  const id = await save(note());
  const first = await app.allowed('play', { id });
  hive.closeChannels('워커가 끊겼다');
  const closed = await ended(first.run_id);
  assert.equal(closed.state, 'failed');
  assert.match(closed.error, /워커가 끊겼다/);

  const second = await app.call('play', { id });
  app.child.kill();
  const restarted = hive.console();
  const after = await restarted.call('play_status', { run_id: second.run_id });
  assert.equal(after.state, 'failed');
  assert.match(after.error, /다시 떠서/);
});
