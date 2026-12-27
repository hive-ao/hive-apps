/**
 * 릴리스 묶음을 저장소 밖에 풀어(node_modules 없음) 하이브 환경 값만 주고 띄운다.
 * HOME·TMPDIR·작업 폴더를 모두 `root` 아래에 두어, 앱이 데이터 폴더 밖에 쓰면 시험이 볼 수 있게 한다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const release = fileURLToPath(new URL('../dist/release/', import.meta.url));

export const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

async function freePort() {
  const s = createServer();
  const port = await listen(s);
  await new Promise((done) => s.close(done));
  return port;
}

export async function startApp(origin) {
  const root = mkdtempSync(join(tmpdir(), 'composer-test-'));
  const dir = join(root, 'app');
  const data = join(dir, 'data');
  for (const d of [dir, join(root, 'home'), join(root, 'tmp')]) mkdirSync(d, { recursive: true });
  const unzip = spawnSync('python3', ['-I', '-m', 'zipfile', '-e', join(release, 'composer-linux-amd64.zip'), dir]);
  assert.equal(unzip.status, 0, String(unzip.stderr));

  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: join(root, 'home'),
      TMPDIR: join(root, 'tmp'),
      HIVE_APP_PORT: String(port),
      HIVE_APP_DATA: data,
      HIVE_APP_ORIGIN: origin,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  const replies = new Map();
  const stray = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const m = JSON.parse(line);
      replies.get(m.id)?.(m);
    } catch {
      stray.push(line);
    }
  });
  let nextId = 0;
  const rpc = (method, params = {}) => {
    const id = ++nextId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((done) => replies.set(id, done));
  };
  // initialize에 답이 왔으면 화면 서버도 떠 있다.
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  return {
    root,
    dir,
    data,
    port,
    rpc,
    stray,
    manifest: JSON.parse(readFileSync(join(dir, 'hive-app.json'), 'utf8')),
    stop() {
      child.kill();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
