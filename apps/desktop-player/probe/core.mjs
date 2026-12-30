#!/usr/bin/env node
/**
 * 실측용 앱의 코어. 표준 입출력으로 콘솔과 JSON 한 줄씩 주고받고, 손을 띄워 소켓으로 부린다.
 * 이 프로세스가 끝나면 소켓이 닫혀 손도 끝난다. 화면을 바꾸는 대상은 텍스트 편집기의 시험 창과
 * 시스템 인증 창뿐이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const EDITOR = 'com.apple.TextEdit';
const EDITOR_FILE = 'desktop-probe.txt';
const AGENT = 'com.apple.SecurityAgent';
const app = join(dirname(fileURLToPath(import.meta.url)), 'DesktopHand.app');
const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let hand;
let serial = 0;
const waiting = new Map();

function attach(socket) {
  hand = socket;
  createInterface({ input: socket }).on('line', (line) => {
    const reply = JSON.parse(line);
    const waiter = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.ok) waiter?.resolve(reply.result);
    else waiter?.reject(new Error(reply.error));
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    hand = undefined;
    for (const waiter of waiting.values()) waiter.reject(new Error('손이 끝났다'));
    waiting.clear();
  });
}

// 소켓은 손이 붙는 동안만 둔다 — 코어가 갑자기 죽어도 남는 파일이 없게.
async function launch() {
  if (hand) return;
  // 유닉스 소켓 경로는 103자까지라 짧은 곳에 둔다.
  const dir = mkdtempSync('/tmp/desktop-hand-');
  const path = join(dir, 'hand.sock');
  const server = createServer();
  let timer;
  try {
    const ready = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('손이 10초 안에 붙지 않았다(서명·실행을 확인한다)')), 10000);
      server.on('error', reject);
      server.once('connection', (socket) => resolve(attach(socket)));
    });
    ready.catch(() => {});
    await new Promise((resolve) => server.listen(path, resolve));
    // LaunchServices 로 띄워야 권한의 책임 프로세스가 하이브가 아니라 손이 된다.
    await run('/usr/bin/open', ['-n', '-g', app, '--args', '--socket', path]);
    await ready;
  } finally {
    clearTimeout(timer);
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function ask(cmd, args = {}) {
  await launch();
  const id = ++serial;
  const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  hand.write(`${JSON.stringify({ ...args, id, cmd })}\n`);
  return reply;
}

async function requireEditorWindow() {
  const front = await ask('front');
  if (front.app !== EDITOR || !front.window?.includes('desktop-probe')) {
    throw new Error('텍스트 편집기의 시험 창이 앞에 있지 않다 — probe.open_editor 를 먼저 부른다');
  }
}

async function password(fake) {
  if (typeof fake !== 'string' || !fake || fake.length > 32) throw new Error('fake_text 는 1~32자다');
  const dialog = spawn('/usr/bin/osascript', ['-e', 'do shell script "true" with administrator privileges'], { stdio: 'ignore' });
  const ended = new Promise((resolve) => dialog.on('close', resolve));
  try {
    let result;
    let failure = '';
    for (let attempt = 0; attempt < 20 && !result?.secure_fields; attempt += 1) {
      await sleep(1000);
      try {
        result = await ask('secure_field', { app: AGENT, text: fake });
      } catch (error) {
        failure = error.message;
      }
    }
    const exit = await Promise.race([ended, sleep(5000).then(() => 'still-open')]);
    return { ...(result ?? { failure }), dialog_exit: exit };
  } finally {
    // 내가 띄운 자식만 내린다. 창이 남아 있으면 함께 닫힌다.
    if (dialog.exitCode === null) dialog.kill();
  }
}

const ACTIONS = {
  status: () => ask('status'),
  request: ({ which }) => ask('request', { which }),
  front: () => ask('front'),
  open_editor: async () => {
    writeFileSync(EDITOR_FILE, '');
    await run('/usr/bin/open', ['-b', EDITOR, EDITOR_FILE]);
    await sleep(1500);
    return ask('front');
  },
  names: () => ask('names', { app: EDITOR }),
  press: async ({ name, role }) => {
    await requireEditorWindow();
    return ask('press', { app: EDITOR, name, ...(role ? { role } : {}) });
  },
  type: ({ text }) => ask('type', { app: EDITOR, window: 'desktop-probe', text }),
  shot: async () => {
    const path = join(process.cwd(), 'shot.png');
    try {
      return await ask('shot', { app: EDITOR, path });
    } finally {
      rmSync(path, { force: true });
    }
  },
  esc: ({ seconds }) => ask('esc', { seconds }),
  password: ({ fake_text }) => password(fake_text),
};

function quit() {
  hand?.destroy();
  process.exit(0);
}
process.on('SIGTERM', quit);
process.on('SIGINT', quit);

createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const { id, action, args } = JSON.parse(line);
    let reply;
    try {
      if (!Object.hasOwn(ACTIONS, action)) throw new Error('모르는 동작');
      reply = { id, ok: true, result: await ACTIONS[action](args ?? {}) };
    } catch (error) {
      reply = { id, ok: false, error: error.message };
    }
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  })
  .on('close', quit);
