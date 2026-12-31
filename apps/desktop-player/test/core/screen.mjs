#!/usr/bin/env node
/**
 * 실화면 시험. 이 맥의 화면에서 마우스와 키보드를 실제로 쓴다 — 텍스트 편집기의 시험 파일과 시험용 창에만.
 * 손의 권한 두 개가 켜져 있어야 하고 도는 동안 마우스·키보드를 만지지 않는다.
 *
 * 사용: node test/core/screen.mjs [이름의 일부]
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..', '..');
const EDITOR = 'com.apple.TextEdit';
const FIXTURE = 'com.hive-ao.desktop-player-fixture';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const work = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-player-screen-')));
const install = join(work, 'core');
cpSync(join(app, 'core'), install, { recursive: true });
chmodSync(join(install, 'core.mjs'), 0o755);
execFileSync(join(app, 'hand', 'build.sh'), [install, 'screen-test'], { stdio: 'inherit' });

const bundle = join(work, 'Fixture.app', 'Contents');
mkdirSync(join(bundle, 'MacOS'), { recursive: true });
writeFileSync(join(bundle, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${FIXTURE}</string><key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
execFileSync('swiftc', ['-swift-version', '5', '-o', join(bundle, 'MacOS', 'Fixture'), join(here, 'fixture', 'Fixture.swift')], { stdio: 'inherit' });

const core = spawn(process.execPath, [join(install, 'core.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
const messages = [];
createInterface({ input: core.stdout }).on('line', (line) => messages.push(JSON.parse(line)));
let serial = 0;

async function until(find, ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const found = messages.find(find);
    if (found) return found;
  }
  throw new Error('코어의 답을 기다리다 시간이 지났다');
}

async function call(cmd, args = {}) {
  const id = ++serial;
  core.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
  const reply = await until((m) => m.id === id);
  if (!reply.ok) throw new Error(`${cmd}: ${reply.error}`);
  return reply.result;
}

async function start(apps, scenes, extra = {}) {
  const run = `r${++serial}`;
  await call('play', { run, scenario: { title: run, apps, scenes }, images: {}, skip: [], keys: {}, ...extra });
  const finished = async () => {
    const done = await until((m) => m.event === 'done' && m.run === run);
    return { ...done, scenes: messages.filter((m) => m.event === 'scene' && m.run === run) };
  };
  return { run, finished };
}

async function play(apps, scenes, extra) {
  const result = await (await start(apps, scenes, extra)).finished();
  const failed = result.scenes.find((s) => s.outcome === 'failed');
  assert.equal(result.outcome, 'passed', failed ? `${failed.scene}: ${failed.error}` : result.error);
  return result;
}

const file = join(work, 'desktop-player-test.txt');
const inEditor = (id, steps, extra = {}) => ({ id, app: EDITOR, window: 'desktop-player-test', do: steps, ...extra });
const inFixture = (id, steps, extra = {}) => ({ id, app: FIXTURE, window: 'desktop-player-fixture', do: steps, ...extra });

const writeAndSave = (text) => [
  inEditor('open', [{ do: 'open' }, { do: 'window' }]),
  inEditor('write', [
    { do: 'click', target: 'role:AXTextArea' },
    { do: 'shortcut', keys: 'cmd+a' },
    { do: 'type', value: text },
    { do: 'shortcut', keys: 'cmd+s' },
  ], { expect: [`text:${text}`] }),
  inEditor('read', [{ do: 'read', target: 'role:AXTextArea' }]),
];

async function editorOnce(text) {
  const result = await play([EDITOR], writeAndSave(text));
  await sleep(500);
  assert.equal(readFileSync(file, 'utf8'), text);
  assert.deepEqual(result.scenes.at(-1).texts, [text]);
}

const TESTS = {
  async '편집기: 열기·입력·단축키·저장이 두 번 이어 통과한다'() {
    await editorOnce('first pass 123');
    await editorOnce('second pass 456');
  },
  async '편집기: 창을 옮기고 크기를 바꿔도 통과한다'() {
    const seen = await call('look', { apps: [EDITOR], app: EDITOR, window: 'desktop-player-test', menu: true });
    const names = new Set(seen.menu.map((m) => m.name));
    const pick = (...wanted) => wanted.find((name) => names.has(name));
    const resize = pick('확대/축소', 'Zoom');
    const move = pick('중앙', '가운데', 'Center', '왼쪽', 'Left');
    assert.ok(resize && move, `윈도우 메뉴의 이름을 못 찾았다: ${resize} ${move}`);
    for (const name of [resize, move]) {
      await play([EDITOR], [inEditor('menu', [{ do: 'window' }, { do: 'click', target: `name:${name}` }, { do: 'wait', seconds: 1 }])]);
    }
    await editorOnce('moved pass 789');
  },
  async '시험 창: 글자와 그림으로 찾아 누르고 끌기·스크롤·두 번·오른쪽 클릭이 화면을 바꾼다'() {
    const clip = await call('clip', { apps: [FIXTURE], app: FIXTURE, rect: { x: 340, y: 46, width: 48, height: 48 } });
    const step = (id, action, expect) => inFixture(id, [action], { expect: [`text:${expect}`] });
    const result = await play([FIXTURE], [
      inFixture('front', [{ do: 'open' }, { do: 'window' }], { expect: ['text:ALPHA BUTTON'] }),
      step('text', { do: 'click', target: 'text:ALPHA BUTTON' }, 'ALPHA OK'),
      step('image', { do: 'click', target: 'image:icon' }, 'ICON OK'),
      step('double', { do: 'double_click', target: 'text:TWICE HERE' }, 'DOUBLE OK'),
      step('right', { do: 'right_click', target: 'text:OTHER SIDE' }, 'RIGHT OK'),
      step('drag', { do: 'drag', target: 'text:DRAG SOURCE', to: 'text:DROP ZONE' }, 'MOVED OK'),
      step('scroll', { do: 'scroll', target: 'text:SCROLL AREA', dy: 5 }, 'SCROLLED OK'),
    ], { images: { icon: clip.png } });
    assert.equal(result.scenes[2].found, 'image:icon');
  },
  async '시험 창: 비밀번호 칸에 키를 넣고, 값은 소식에 없고 그림을 찍지 않는다'() {
    const value = 'fake-secret-42';
    const result = await play([FIXTURE], [
      inFixture('front', [{ do: 'open' }]),
      inFixture('key', [{ do: 'key', keyName: 'DESKTOP_FAKE', target: 'role:AXTextField' }]),
    ], { keys: { DESKTOP_FAKE: { app: FIXTURE, value } } });
    assert.equal(result.scenes[1].shot, undefined);
    assert.ok(!JSON.stringify(messages).includes(value));
  },
  async '시험 창: 시나리오가 보낸 Esc 에는 멈추지 않는다'() {
    await play([FIXTURE], [inFixture('own', [{ do: 'open' }, { do: 'shortcut', keys: 'esc' }, { do: 'wait', seconds: 1 }])]);
  },
  async '시험 창: 비밀번호 칸이 앞일 때도 밖에서 온 Esc 로 멈춘다'() {
    const started = await start([FIXTURE], [
      inFixture('focus', [{ do: 'open' }, { do: 'click', target: 'role:AXTextField' }]),
      inFixture('wait', [{ do: 'wait', seconds: 30 }]),
    ]);
    await until((m) => m.event === 'scene' && m.run === started.run && m.scene === 'focus');
    await sleep(500);
    execFileSync(process.execPath, [join(here, 'fixture', 'esc.mjs'), join(install, 'core.mjs')], { stdio: 'inherit' });
    const result = await started.finished();
    assert.deepEqual([result.outcome, result.by], ['stopped', 'esc']);
  },
};

let failures = 0;
try {
  writeFileSync(file, '');
  const status = await call('status');
  assert.ok(status.accessibility && status.screen && !status.reasons.length, `시험할 수 없다: ${status.reasons}`);
  execFileSync('/usr/bin/open', ['-b', EDITOR, file]);
  // LaunchServices 에 올려야 open 장면이 번들 id 로 앱을 찾는다.
  execFileSync('/usr/bin/open', ['-n', join(work, 'Fixture.app')]);
  await sleep(2000);
  for (const [name, run] of Object.entries(TESTS)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try {
      await run();
      console.log(`통과  ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`실패  ${name}\n      ${error.message}`);
    }
  }
} finally {
  // 내가 띄운 시험용 창만 내린다 — 이번 작업 폴더의 실행 파일이다.
  try {
    for (const pid of execFileSync('/usr/bin/pgrep', ['-f', join(bundle, 'MacOS', 'Fixture')]).toString().split('\n').filter(Boolean)) process.kill(Number(pid));
  } catch {
    // 띄우기 전에 끝났다.
  }
  core.stdin.end();
  await sleep(500);
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = failures ? 1 : 0;
