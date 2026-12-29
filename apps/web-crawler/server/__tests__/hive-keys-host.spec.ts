/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { createHiveKeysTransport, HiveLoginKeys, KEY_REQUEST_COOLDOWN_MS } from '../src/hive-keys.js';
import type { Notification } from '../src/notify.js';

const HOST = 'site.test';
const STORED: Record<string, string> = { LOGIN_X_USER: 'user-value-11', LOGIN_X_PASS: 'pass-value-22', API_X: 'api-value-33' };
const LOGIN = { usernameKey: 'LOGIN_X_USER', passwordKey: 'LOGIN_X_PASS' };

/** 하이브처럼 허용 호스트를 지키는 가짜 앱 API다 — host가 비거나 다르면 `denied`다. */
describe('키 읽기의 허용 호스트', () => {
  let server: Server;
  let origin: string;
  const requested: string[][] = [];
  const dirs: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const { names, host } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { names: string[]; host?: string };
        const values: Record<string, string> = {};
        const missing: string[] = [];
        const denied: string[] = [];
        if (req.url === '/app-api/v1/keys.request') requested.push(names);
        else {
          for (const name of names) {
            if (STORED[name] === undefined) missing.push(name);
            else if (host !== HOST) denied.push(name);
            else values[name] = STORED[name]!;
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ values, missing, denied }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    requested.length = 0;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'kh-'));
    dirs.push(dir);
    const logs: string[] = [];
    const notified: Notification[] = [];
    const clock = { now: 1_000 };
    const transport = createHiveKeysTransport({ HIVE_APP_API: `${origin}/app-api` }, (m) => logs.push(m))!;
    const keys = new HiveLoginKeys(dir, transport, () => clock.now, async (n) => {
      notified.push(n);
    });
    return { keys, logs, notified, clock };
  };

  it('허용된 호스트에는 로그인 키와 API 키가 나온다', async () => {
    const { keys, notified } = setup();
    expect(await keys.credentials(LOGIN, { host: HOST, title: 't' })).toMatchObject({ status: 'ok', username: 'user-value-11', password: 'pass-value-22' });
    expect(await keys.secrets(['API_X'], { host: HOST, title: 't' })).toEqual({ status: 'ok', values: { API_X: 'api-value-33' } });
    expect(notified).toEqual([]);
    expect(requested).toEqual([]);
  });

  it('허용되지 않은 호스트면 청하지 않고 이름·호스트마다 한 시간에 한 번 알린다', async () => {
    const { keys, logs, notified, clock } = setup();
    const context = { host: 'other.test', title: 't' };
    expect(await keys.credentials(LOGIN, context)).toEqual({ status: 'missing', missing: ['LOGIN_X_USER', 'LOGIN_X_PASS'] });
    expect(await keys.secrets(['API_X'], context)).toEqual({ status: 'missing', missing: ['API_X'] });
    await keys.credentials(LOGIN, context);
    await keys.secrets(['API_X'], context);

    expect(requested).toEqual([]);
    expect(notified).toHaveLength(3);
    for (const [index, name] of ['LOGIN_X_USER', 'LOGIN_X_PASS', 'API_X'].entries()) {
      expect(notified[index]!.body).toContain(`hivectl key hosts ${name} --app web-crawler --add other.test`);
    }
    for (const { body } of notified) expect(body).not.toMatch(/key set|--allow-host/);
    const said = JSON.stringify(notified) + logs.join('\n');
    for (const value of Object.values(STORED)) expect(said).not.toContain(value);

    clock.now += KEY_REQUEST_COOLDOWN_MS;
    await keys.secrets(['API_X'], context);
    expect(notified).toHaveLength(4);
  });

  it('없는 키는 청하고, 거절된 키와 섞여 있으면 없는 것만 청한다', async () => {
    const { keys, notified } = setup();
    expect(await keys.secrets(['API_X', 'API_NONE'], { host: 'other.test', title: 't' })).toEqual({ status: 'missing', missing: ['API_X', 'API_NONE'] });
    expect(requested).toEqual([['API_NONE']]);
    expect(notified).toHaveLength(1);
  });
});
