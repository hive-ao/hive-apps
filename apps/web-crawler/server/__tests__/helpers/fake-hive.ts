/**
 * 하이브 앱 API의 코어 통로를 흉내 낸다 — 빌드한 코어를 워커마다의 작업 폴더에서 띄우고, 줄에 번호를 매겨 주고받는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-30
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

/** 빌드한 코어 — `pnpm build` 뒤에 있다. */
const CORE = join(__dirname, '..', '..', 'dist', 'core', 'main.js');

export const WORKERS = [
  { id: 'w-main', name: '메인', main: true, connected: true, core: 'installed', default: true },
  { id: 'w-sub', name: '서브', main: false, connected: true, core: 'installed' },
  { id: 'w-bare', name: '빈PC', main: false, connected: true, core: 'none' },
];

interface Channel {
  worker: string;
  dir: string;
  child: ChildProcess;
  lines: string[];
  /** 콘솔이 보낸 줄 가운데 다음 번호. */
  next: number;
  exited: boolean;
  wake: () => void;
}

export async function startFakeHive(root: string) {
  const appData = join(root, 'app-data');
  const channels = new Map<string, Channel>();
  /** 띄운 통로를 차례로 적는다 — `워커`. */
  const opened: string[] = [];
  const calls: string[] = [];
  const gets: string[][] = [];
  let dropping = 0;
  let count = 0;

  const open = (worker: string): string => {
    const id = `ch${(count += 1)}`;
    const dir = join(root, 'work', id);
    mkdirSync(join(dir, 'tmp'), { recursive: true });
    mkdirSync(join(dir, 'home'), { recursive: true });
    const env = { HIVE_CORE_MODE: 'channel', HIVE_CORE_DATA: join(root, 'core-data', worker), HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), PATH: process.env.PATH };
    const child = spawn(process.execPath, [CORE], { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const channel: Channel = { worker, dir, child, lines: [], next: 1, exited: false, wake: () => undefined };
    createInterface({ input: child.stdout!, crlfDelay: Infinity }).on('line', (line) => (channel.lines.push(line), channel.wake()));
    child.stdin!.on('error', () => undefined);
    child.on('close', () => ((channel.exited = true), channel.wake()));
    channels.set(id, channel);
    opened.push(worker);
    return id;
  };

  const stop = async (channel: Channel): Promise<void> => {
    if (!channel.exited) {
      const done = new Promise((resolve) => channel.child.once('close', resolve));
      channel.child.stdin!.end();
      await done;
    }
    rmSync(channel.dir, { recursive: true, force: true });
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const method = req.url!.replace('/app-api/v1/', '');
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { worker?: string; channel_id?: string; seq?: number; lines?: string[]; after?: number; paths?: string[] };
        calls.push(method);
        const reply = (value: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        const refuse = (status: number, reason: string): void => void res.writeHead(status).end(`${reason}\n`);
        if (method === 'workers.list') return reply({ workers: WORKERS });
        if (method === 'core.open') {
          const worker = WORKERS.find((w) => w.id === body.worker);
          if (worker?.core !== 'installed') return refuse(409, `그 워커에 코어가 깔려 있지 않다: ${worker?.name ?? body.worker}`);
          return reply({ ok: true, channel_id: open(worker.id), worker: worker.id });
        }
        const channel = channels.get(body.channel_id!);
        if (method === 'core.close') {
          channels.delete(body.channel_id!);
          if (channel) await stop(channel);
          return reply({ ok: true });
        }
        if (!channel) return refuse(404, '그런 코어 통로가 없다');
        if (dropping > 0) {
          dropping -= 1;
          return refuse(409, '워커 연결이 끊겨 있다');
        }
        if (method === 'core.send') {
          body.lines!.forEach((line, i) => {
            if (body.seq! + i < channel.next) return;
            channel.child.stdin!.write(`${line}\n`);
            channel.next += 1;
          });
          return reply({ next: channel.next });
        }
        if (method === 'core.receive') {
          if (channel.lines.length <= body.after! && !channel.exited) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 500);
              channel.wake = () => (clearTimeout(timer), resolve());
            });
          }
          const lines = channel.lines.slice(body.after!).map((line, i) => ({ seq: body.after! + i + 1, line }));
          return reply({ lines, ...(channel.exited ? { closed: true, reason: '코어가 끝났다' } : {}) });
        }
        // core.get
        gets.push(body.paths!);
        const files = body.paths!.map((path) => {
          const to = join(appData, 'core-files', body.channel_id!, path);
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(join(channel.dir, path), to);
          return { file: path, path: to };
        });
        return reply({ ok: true, files });
      })().catch((error: unknown) => res.writeHead(400).end(String(error)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    appData,
    env: { HIVE_APP_API: `http://127.0.0.1:${(server.address() as AddressInfo).port}/app-api`, HIVE_APP_DATA: appData },
    opened,
    calls,
    gets,
    /** 다음 `n`번의 send·receive·get을 링크 끊김으로 거절한다. */
    dropLink: (n: number) => void (dropping = n),
    /** 열린 통로의 코어를 강제로 죽인다. */
    killCores: () => channels.forEach((c) => c.child.kill('SIGKILL')),
    running: () => [...channels.values()].filter((c) => !c.exited).length,
    workDirs: () => (existsSync(join(root, 'work')) ? [...Array(count).keys()].filter((i) => existsSync(join(root, 'work', `ch${i + 1}`))).length : 0),
    async close() {
      await Promise.all([...channels.values()].map(stop));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
