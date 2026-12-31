/**
 * 앱 화면 서버 — 127.0.0.1에서만 듣고, 정해 둔 화면 파일과 화면이 부르는 앱 동작만 낸다.
 * 허락과 검사는 앱 동작이 갖는다. 허락하는 길(on_decision)은 화면에 내지 않는다.
 *
 * - GET  / · /app.js
 * - POST /api/<동작> · /api/workers
 * - GET  /api/shot?run=<실행 id>&scene=<장면 id>
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const CALLS = new Set([
  'scenario_list', 'scenario_get', 'scenario_delete', 'play', 'play_status', 'run_list', 'run_get',
  'stop', 'status', 'request_permission', 'grant_list', 'grant_revoke',
]);
const MAX_BODY = 64 * 1024;

export function startScreen({ port, origin, actions, api }) {
  const uiDir = new URL('../ui/', import.meta.url);

  async function readJson(request) {
    if (!request.headers['content-type']?.startsWith('application/json')) throw Object.assign(new Error('Content-Type은 application/json이어야 한다'), { status: 415 });
    let raw = '';
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > MAX_BODY) throw Object.assign(new Error('본문이 너무 크다'), { status: 413 });
    }
    return JSON.parse(raw || '{}');
  }

  async function handle(request, response) {
    const reply = (status, type, body) => {
      response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(body);
    };
    const json = (body) => reply(200, 'application/json; charset=utf-8', JSON.stringify(body));
    const missing = () => Object.assign(new Error('없는 주소다'), { status: 404 });

    const from = request.headers.origin;
    const write = request.method !== 'GET';
    if (write ? from !== origin || !origin : from !== undefined && from !== origin) {
      throw Object.assign(new Error('허락하지 않은 출처다'), { status: 403 });
    }

    const url = new URL(request.url, 'http://localhost');
    if (!write) {
      if (Object.hasOwn(FILES, url.pathname)) {
        const [name, type] = FILES[url.pathname];
        return reply(200, type, await readFile(new URL(name, uiDir)));
      }
      if (url.pathname === '/api/shot') {
        const run = await actions.run_get.run({ run_id: url.searchParams.get('run') });
        const shot = run.scenes.find((s) => s.scene === url.searchParams.get('scene'))?.shot;
        if (!shot) throw missing();
        return reply(200, 'image/png', await readFile(shot));
      }
      throw missing();
    }

    if (request.method !== 'POST' || !url.pathname.startsWith('/api/')) throw missing();
    const name = url.pathname.slice('/api/'.length);
    if (name === 'workers') return json(await api('workers.list', {}));
    if (!CALLS.has(name)) throw missing();
    const args = await readJson(request);
    for (const need of actions[name].required ?? []) if (args[need] === undefined) throw new Error(`${need} 이 필요하다`);
    return json(await actions[name].run(args));
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      response.writeHead(error.status ?? 400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ error: error.message }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
