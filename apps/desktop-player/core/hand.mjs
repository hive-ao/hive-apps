/**
 * 손(DesktopHand.app)을 띄워 유닉스 소켓으로 부린다. 처음 시킬 때 띄우고, 끊기면 다음에 다시 띄운다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const REPLY_MS = 30_000;
const run = promisify(execFile);

export function createHand({ app, onEscape }) {
  let attached;
  const dirs = new Set();

  function attach(socket) {
    const link = { socket, waiting: new Map(), serial: 0 };
    createInterface({ input: socket }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.event === 'esc') return onEscape();
      const waiter = link.waiting.get(message.id);
      link.waiting.delete(message.id);
      if (message.ok) waiter?.resolve(message.result);
      else waiter?.reject(new Error(message.error));
      return undefined;
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      attached = undefined;
      for (const waiter of link.waiting.values()) waiter.reject(new Error('손이 끝났다'));
      link.waiting.clear();
    });
    return link;
  }

  // 소켓 파일은 손이 붙는 동안만 둔다 — 코어가 갑자기 죽어도 남지 않게.
  async function launch() {
    // 유닉스 소켓 경로는 103자까지라 짧은 곳에 둔다.
    const dir = mkdtempSync('/tmp/desktop-hand-');
    dirs.add(dir);
    const path = join(dir, 'hand.sock');
    const server = createServer();
    let timer;
    try {
      const ready = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('손이 10초 안에 붙지 않았다(서명·실행을 확인한다)')), 10_000);
        server.on('error', reject);
        server.once('connection', (socket) => resolve(attach(socket)));
      });
      ready.catch(() => {});
      await new Promise((resolve) => server.listen(path, resolve));
      // LaunchServices 로 띄워야 권한의 책임 프로세스가 하이브가 아니라 손이 된다.
      await run('/usr/bin/open', ['-n', '-g', app, '--args', '--socket', path]);
      return await ready;
    } finally {
      clearTimeout(timer);
      server.close();
      rmSync(dir, { recursive: true, force: true });
      dirs.delete(dir);
    }
  }

  return {
    async send(cmd, args = {}) {
      attached ??= launch();
      let link;
      try {
        link = await attached;
      } catch (error) {
        attached = undefined;
        throw error;
      }
      const id = (link.serial += 1);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          link.waiting.delete(id);
          reject(new Error(`손이 ${REPLY_MS / 1000}초 안에 답하지 않았다`));
        }, REPLY_MS);
        link.waiting.set(id, {
          resolve: (value) => { clearTimeout(timer); resolve(value); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        });
        link.socket.write(`${JSON.stringify({ ...args, id, cmd })}\n`);
      });
    },
    async close() {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
      (await attached?.catch(() => undefined))?.socket.destroy();
    },
  };
}
