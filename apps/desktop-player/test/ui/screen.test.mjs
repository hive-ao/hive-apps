/**
 * 화면의 완료 기준. 가짜 코어·가짜 앱 API 위의 콘솔을 창 없는 Chrome 으로 연다. 화면을 조작하지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { fakeHive, PNG, until } from '../console/fake.mjs';
import { CHROME, openPage } from './browser.mjs';

const EDITOR = 'com.apple.TextEdit';
const MAIL = 'com.apple.mail';
const SECRET = 'p4ss-should-never-show';
const skip = CHROME ? false : 'Chrome 이 없다(CHROME_PATH 로 알려 준다)';

const report = () => ({
  title: '주간 보고 보내기',
  apps: [MAIL, EDITOR],
  scenes: [
    { id: 'open', caption: '보고서 파일을 연다', app: EDITOR, do: [{ do: 'open' }] },
    { id: 'login', caption: '로그인한다', app: MAIL, do: [{ do: 'key', keyName: 'DESKTOP_PW', target: 'role:AXTextField' }] },
    { id: 'send', caption: '보고를 보낸다', app: MAIL, do: [{ do: 'click', target: 'name:보내기' }], writes: { kind: 'send', to: '팀' } },
  ],
});
const memo = () => ({ title: '메모 저장 확인', apps: [EDITOR], scenes: [{ id: 'save', caption: '저장한다', app: EDITOR, do: [{ do: 'shortcut', keys: 'cmd+s' }] }] });

const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

async function setup(t, { scenarios = [report()], size, prepare } = {}) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { HIVE_APP_PORT: String(port), HIVE_APP_ORIGIN: origin });
  const hive = await fakeHive(t);
  delete process.env.HIVE_APP_PORT;
  delete process.env.HIVE_APP_ORIGIN;
  hive.keys.DESKTOP_PW = SECRET;
  hive.workers = [
    { id: 'w1', name: '맥북 프로', main: true, default: true, connected: true, core: 'installed' },
    { id: 'w2', name: '작업용 PC', connected: true, core: 'failed', core_error: '이 릴리스에 windows-amd64 코어가 없다' },
  ];
  hive.permissions = { accessibility: true, screen: true };
  hive.reply = (command) => (command.cmd === 'status' ? { result: { ...hive.permissions, reasons: [] } } : undefined);
  prepare?.(hive);
  const app = hive.console();
  const ids = [];
  for (const scenario of scenarios) ids.push((await app.call('scenario_save', { scenario })).id);
  const page = await openPage(t, `${origin}/`, size);
  const emit = (message) => hive.emit('w1', { run: hive.plays().at(-1).run, ...message });
  const answerAll = async (text = '한다') => {
    for (const { id } of hive.decisions) await app.call('on_decision', { decision_id: id, answer: text });
  };
  /** 재생을 눌러 허락까지 주고 코어에 play 가 갈 때까지. */
  const start = async (button = '재생') => {
    const before = hive.plays().length;
    await page.click(button);
    await until(async () => hive.plays().length > before || (await page.text()).includes('모두 허락하면'), '허락이나 재생');
    if (hive.plays().length === before) {
      await answerAll();
      await until(() => hive.plays().length > before, '재생');
    }
    await page.seen('재생 중');
  };
  return { hive, app, page, ids, origin, emit, answerAll, start };
}

test('허락이 없으면 기다리는 허락이 보이고, 답이 오면 스스로 재생한다. 끝나면 장면별 결과와 그림', { skip }, async (t) => {
  const { hive, page, emit, answerAll } = await setup(t);
  await page.seen('mail, TextEdit에서 장면 3개');
  await page.click('재생');
  await page.seen('하이브에서 허락을 기다린다');
  for (const words of ['앱 다루기', '보내기', '키 넣기', '기다림', 'DESKTOP_PW']) assert.ok((await page.text()).includes(words), words);
  assert.equal(await page.disabled('재생'), true);
  assert.equal(await page.disabled('검증만 하기'), false);
  assert.ok(await page.run("[...document.querySelectorAll('button')].some((b) => b.innerText === '결정 열기')"));
  assert.equal(hive.plays().length, 0);

  await answerAll();
  await until(() => hive.plays().length === 1, '스스로 재생');
  await page.seen('맥북 프로에서 재생 중');
  await page.seen('1번째 장면을 하고 있다');
  emit({ event: 'scene', scene: 'open', outcome: 'passed', shot: PNG });
  emit({ event: 'scene', scene: 'login', outcome: 'passed' });
  emit({ event: 'scene', scene: 'send', outcome: 'failed', error: '「보내기」를 찾지 못해 누르지 않고 멈췄다', shot: PNG });
  emit({ event: 'done', outcome: 'failed', error: '장면 실패' });
  await page.seen('3번 장면에서 실패');
  await page.seen('찾지 못해');
  await page.until("document.querySelector('.pic img')?.getAttribute('src').includes('scene=send')");
  assert.equal((await page.run("fetch(document.querySelector('.pic img').src).then((r) => r.headers.get('content-type'))")), 'image/png');
  for (const words of ['통과', '실패', '준 허락', '시나리오 지우기']) assert.ok((await page.text()).includes(words), words);

  // 키 값은 화면에도 화면이 받는 응답에도 없다.
  const everything = await page.run(`(async () => {
    const post = (name, body) => fetch('./api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.text());
    const list = await post('run_list', {});
    const parts = [document.documentElement.outerHTML, list, await post('grant_list', {}), await post('status', {}), await post('workers', {})];
    for (const run of JSON.parse(list).runs) parts.push(await post('run_get', { run_id: run.id }), await post('play_status', { run_id: run.id }));
    return parts.join('');
  })()`);
  assert.ok(!everything.includes(SECRET));
});

test('멈춤: 새로 연 화면에도 도는 재생과 멈춤이 있고, 누르면 단추로 멈춤이 남는다. Esc 로 멈춘 것은 갈린다', { skip }, async (t) => {
  const { app, page, start, emit } = await setup(t);
  await start();
  await page.open();
  await page.seen('맥북 프로에서 재생 중');
  await page.click('멈춤');
  await page.seen('단추로 멈춤');
  const { runs } = await app.call('run_list');
  assert.deepEqual([runs[0].state, runs[0].by], ['stopped', 'button']);

  await start();
  emit({ event: 'done', outcome: 'stopped', by: 'esc' });
  await page.seen('Esc로 멈춤');
  await page.seen('그 PC에서 Esc를 눌러 멈췄다.');
});

test('거두기: 그 줄만 사라지고 다음 재생에서 다시 묻는다. 기다리는 허락도 거둔다', { skip }, async (t) => {
  const { hive, page } = await setup(t);
  await page.click('재생');
  await page.seen('하이브에서 허락을 기다린다');
  const asked = hive.decisions.length;
  const waiting = () => page.run("document.querySelectorAll('[aria-label=\"기다리는 허락\"] tbody tr').length");
  assert.equal(await waiting(), asked);
  await page.click('mail에 DESKTOP_PW 허락 거두기');
  await page.until(`document.querySelectorAll('[aria-label="기다리는 허락"] tbody tr').length === ${asked - 1}`);
  // 새로 열어도 남은 기다림이 보이고, 「재생」은 거둔 것만 새 결정으로 다시 묻는다.
  await page.open();
  await page.seen('하이브에서 허락을 기다린다');
  assert.equal(await waiting(), asked - 1);
  await page.click('재생');
  await until(() => hive.decisions.length === asked + 1, '새 결정');
  assert.match(hive.decisions.at(-1).text, /DESKTOP_PW/);
  assert.equal(hive.plays().length, 0);
});

test('준 허락을 거두면 그 줄만 사라지고, 도는 재생은 멈추고, 다음 재생에서 다시 묻는다', { skip }, async (t) => {
  const { hive, page, start } = await setup(t);
  await start();
  const rows = () => page.run("document.querySelectorAll('[aria-label=\"준 허락\"] tbody tr').length");
  const before = await rows();
  await page.click('맥북 프로의 TextEdit 허락 거두기');
  await page.until(`document.querySelectorAll('[aria-label="준 허락"] tbody tr').length === ${before - 1}`);
  await page.seen('허락을 거둬 멈춤');
  const asked = hive.decisions.length;
  await page.click('재생');
  await until(() => hive.decisions.length === asked + 1, '다시 묻기');
  assert.match(hive.decisions.at(-1).text, /TextEdit/);
});

test('지우기는 확인을 거쳐야 지워지고, 실행 기록도 함께 지워진다. 마지막이면 빈 화면', { skip }, async (t) => {
  const { app, page, start, emit } = await setup(t, { scenarios: [memo()] });
  await start();
  emit({ event: 'done', outcome: 'passed' });
  await page.until("!document.body.innerText.includes('재생 중')");
  await page.click('시나리오 지우기');
  await page.seen('이 시나리오를 지울까?');
  await page.click('그대로 두기');
  assert.equal((await app.call('scenario_list')).scenarios.length, 1);
  await page.click('시나리오 지우기');
  await page.click('지우기');
  await page.seen('아직 시나리오가 없다');
  assert.equal((await app.call('scenario_list')).scenarios.length, 0);
  assert.equal((await app.call('run_list')).runs.length, 0);
  assert.equal(await page.run("document.getElementById('head').hidden"), true);
});

test('권한이 꺼진 PC 와 macOS 가 아닌 PC 에서는 재생이 눌리지 않고 까닭이 보인다', { skip }, async (t) => {
  const { hive, page } = await setup(t, { prepare: (h) => { h.permissions = { accessibility: true, screen: false }; } });
  await page.seen('맥북 프로에서 권한 두 개를 켜야 한다');
  assert.match(await page.text(), /손쉬운 사용\s*켜짐[\s\S]*화면 및 시스템 오디오 녹음\s*꺼짐/);
  assert.equal(await page.disabled('재생'), true);
  assert.equal(await page.disabled('검증만 하기'), true);
  await page.click('권한 요청하기');
  await until(() => hive.commands.some((c) => c.cmd === 'request' && c.which === 'screen'), '권한 요청');

  await page.select('재생할 PC', 'w2');
  await page.seen('작업용 PC에서는 재생할 수 없다');
  await page.seen('windows-amd64');
  assert.equal(await page.disabled('재생'), true);

  await page.select('재생할 PC', 'w1');
  await page.seen('권한 두 개를 켜야 한다');
  hive.permissions = { accessibility: true, screen: true };
  await page.click('다시 확인');
  await page.until("!document.body.innerText.includes('권한 두 개')");
  assert.equal(await page.disabled('재생'), false);
});

test('폰 폭 390 에서 가로로 넘치지 않는다', { skip }, async (t) => {
  const long = report();
  long.title = '아주긴제목의시나리오'.repeat(5);
  const { page, start, emit } = await setup(t, { scenarios: [long, memo()], size: { width: 390, height: 844 } });
  const fits = async (what) => {
    const wide = await page.run("Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll('.main, .head')].map((e) => e.scrollWidth - e.clientWidth + innerWidth))");
    assert.ok(wide <= 390, `${what}: ${wide}`);
  };
  await page.select('시나리오', await page.run(`[...document.querySelectorAll('select[aria-label="시나리오"] option')].find((o) => o.text.startsWith('아주긴')).value`));
  await page.seen('장면 3개');
  await fits('처음');
  await page.click('재생');
  await page.seen('하이브에서 허락을 기다린다');
  await fits('허락');
  await page.click('재생 취소');
  await start();
  emit({ event: 'done', outcome: 'failed', error: 'x'.repeat(200) });
  await page.until("!document.body.innerText.includes('재생 중')");
  await fits('결과');
  await page.click('시나리오 지우기');
  await fits('확인');
});

test('화면 서버: 남의 Origin 과 Origin 없는 쓰기는 거절하고, 허락하는 길은 없다', { skip: false }, async (t) => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { HIVE_APP_PORT: String(port), HIVE_APP_ORIGIN: origin });
  const hive = await fakeHive(t);
  delete process.env.HIVE_APP_PORT;
  delete process.env.HIVE_APP_ORIGIN;
  await hive.console().call('scenario_list');
  const post = async (name, headers) => (await fetch(`${origin}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' })).status;
  assert.equal(await post('scenario_list', { Origin: origin }), 200);
  assert.equal(await post('scenario_list', { Origin: 'http://evil.example' }), 403);
  assert.equal(await post('scenario_list', {}), 403);
  assert.equal(await post('on_decision', { Origin: origin }), 404);
  assert.equal(await post('scenario_save', { Origin: origin }), 404);
  assert.equal((await fetch(`${origin}/`, { headers: { Origin: 'http://evil.example' } })).status, 403);
});
