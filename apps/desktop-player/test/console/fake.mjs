/**
 * 가짜 앱 API(가짜 코어 포함)와 콘솔 자식 프로세스. 화면을 조작하지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../../console/server.mjs', import.meta.url));
export const PNG = Buffer.from('fake-png').toString('base64');

export async function fakeHive(t) {
  const hive = {
    decisions: [],
    notifications: [],
    keyRequests: [],
    keys: {},
    commands: [],
    channels: new Map(),
    workers: [
      { id: 'w1', name: '메인', main: true, default: true, connected: true },
      { id: 'w2', name: '서브', main: false, connected: true },
    ],
    /** 코어의 답을 바꾸고 싶을 때. undefined 면 기본 답 */
    reply: () => undefined,
    emit(worker, message) {
      for (const channel of this.channels.values()) if (channel.worker === worker && !channel.closed) channel.push(message);
    },
    closeChannels(reason) {
      for (const channel of this.channels.values()) {
        channel.closed = reason;
        channel.wake?.();
      }
    },
    plays() {
      return this.commands.filter((c) => c.cmd === 'play');
    },
  };
  let serial = 0;

  const methods = {
    'workers.list': () => ({ ok: true, workers: hive.workers }),
    'decision.raise': ({ text }) => {
      const id = `d${hive.decisions.length + 1}`;
      hive.decisions.push({ id, text });
      return { ok: true, decision_id: id };
    },
    notify: (body) => (hive.notifications.push(body), { ok: true }),
    'keys.read': ({ names }) => ({ values: Object.fromEntries(names.filter((n) => hive.keys[n]).map((n) => [n, hive.keys[n]])), missing: [], denied: [] }),
    'keys.request': (body) => (hive.keyRequests.push(body), { ok: true, missing: body.names }),
    'core.open': ({ worker }) => {
      const channel = { id: `c${++serial}`, worker, lines: [], seq: 0, next: 1 };
      channel.push = (message) => {
        channel.lines.push({ seq: ++channel.seq, line: JSON.stringify(message) });
        channel.wake?.();
      };
      hive.channels.set(channel.id, channel);
      return { ok: true, channel_id: channel.id, worker };
    },
    'core.send': ({ channel_id: id, seq, lines }) => {
      const channel = hive.channels.get(id);
      for (const line of lines) {
        const command = JSON.parse(line);
        hive.commands.push({ ...command, worker: channel.worker });
        const custom = hive.reply(command, channel);
        channel.push({ id: command.id, ok: true, result: {}, ...custom });
        if (command.cmd === 'stop') channel.push({ event: 'done', run: command.run, outcome: 'stopped', by: 'button' });
      }
      return { next: seq + lines.length };
    },
    'core.receive': async ({ channel_id: id, after }) => {
      const channel = hive.channels.get(id);
      const pending = () => channel.lines.filter((l) => l.seq > after);
      if (!pending().length && !channel.closed) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 200);
          channel.wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      return { lines: pending(), ...(channel.closed ? { closed: true, reason: channel.closed } : {}) };
    },
    'core.close': ({ channel_id: id }) => (hive.channels.delete(id), { ok: true }),
  };

  const http = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const method = methods[request.url.replace('/v1/', '')];
    if (!method) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(await method(JSON.parse(raw))));
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const dataDir = mkdtempSync(join(tmpdir(), 'desktop-player-test-'));
  const env = { ...process.env, HIVE_APP_API: `http://127.0.0.1:${http.address().port}`, HIVE_APP_TOKEN: 'test', HIVE_APP_DATA: dataDir };
  const children = [];
  t.after(() => {
    for (const child of children) child.kill();
    http.closeAllConnections();
    http.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  hive.dataDir = dataDir;
  hive.console = () => {
    const child = spawn(process.execPath, [server], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    children.push(child);
    const waiting = new Map();
    let id = 0;
    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message.result);
    });
    const rpc = (method, params) => new Promise((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const call = async (name, args = {}) => {
      const result = await rpc('tools/call', { name, arguments: args });
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    /** 기다리는 결정에 모두 같은 답을 준다. */
    const answer = async (result, text = '한다') => {
      for (const { decision_id: decision } of result.decisions) await call('on_decision', { decision_id: decision, answer: text });
    };
    /** 허락을 주고 다시 부른다. */
    const allowed = async (name, args) => {
      const first = await call(name, args);
      if (first.status !== 'waiting_approval') return first;
      await answer(first);
      return call(name, args);
    };
    return { rpc, call, answer, allowed, child };
  };
  return hive;
}

export async function until(check, what = '조건') {
  for (let i = 0; i < 300; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${what} 을 기다리다 시간이 지났다`);
}
