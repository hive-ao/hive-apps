/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-09
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { executeWebCrawler } from '@autocast/web-crawler';
import { App } from '../src/app.js';
import { classifyFailure } from '../src/failure.js';
import { createHiveKeysTransport, HiveLoginKeys } from '../src/hive-keys.js';
import { createNotifier } from '../src/notify.js';
import { SITE_PASS, SITE_USER, startLoginSite } from './helpers/login-site.js';

const USER_KEY = 'LOGIN_X_USER';
const PASS_KEY = 'LOGIN_X_PASS';
const ALLOWED = [USER_KEY, PASS_KEY];
/** 빌드한 코어 — `pnpm build` 뒤에 있다. */
const CORE = join(__dirname, '..', 'dist', 'core', 'main.js');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 하이브 앱 API 계약(`POST /app-api/v1/{method}`, 점 구분 메서드)만 받는 가짜 서버다. */
describe('하이브 앱 API 키 경로(가짜 하이브 서버)', () => {
  let server: Server;
  let origin: string;
  const hits: string[] = [];
  const dirs: string[] = [];
  let mode: 'ok' | 'forbidden' | 'unauthorized' | 'limited' | 'broken' | 'garbled' | 'absent' = 'ok';
  /** 앞의 이만큼은 429로 거절한다. */
  let limitNext = 0;
  let stored: Record<string, string> = { [USER_KEY]: 'u1', [PASS_KEY]: 'secret-pass-77' };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        hits.push(`${req.method} ${req.url}`);
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST' || (req.url !== '/app-api/v1/keys.read' && req.url !== '/app-api/v1/keys.request')) return send(404, {});
        if (mode === 'unauthorized') return send(401, {});
        if (mode === 'limited' || limitNext-- > 0) return send(429, {});
        if (mode === 'broken') return send(500, {});
        if (mode === 'garbled') return void res.writeHead(200).end('secret-pass-77');
        const names = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { names?: string[] }).names ?? [];
        if (mode === 'forbidden' || names.some((n) => !ALLOWED.includes(n))) return send(403, {});
        if (req.url === '/app-api/v1/keys.read' && mode === 'absent') return send(200, { values: {}, missing: names });
        if (req.url === '/app-api/v1/keys.read') return send(200, { values: stored, missing: [] });
        return send(200, { ok: true, missing: [] });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const transport = (logs: string[], rateWaitMs?: number) => createHiveKeysTransport({ HIVE_APP_API: `${origin}/app-api` }, (m) => logs.push(m), rateWaitMs)!;
  const keysWith = (logs: string[], rateWaitMs?: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'hk-'));
    dirs.push(dir);
    return new HiveLoginKeys(dir, transport(logs, rateWaitMs));
  };
  const LOGIN = { usernameKey: USER_KEY, passwordKey: PASS_KEY };
  const CONTEXT = { host: 'x', title: 't' };

  it('keys.read·keys.request가 점 경로(/app-api/v1/keys.read)로 가서 키로 로그인 자격이 나온다', async () => {
    mode = 'ok';
    hits.length = 0;
    const dir = mkdtempSync(join(tmpdir(), 'hk-'));
    dirs.push(dir);
    const keys = new HiveLoginKeys(dir, transport([]));
    const credentials = await keys.credentials({ usernameKey: USER_KEY, passwordKey: PASS_KEY }, { host: 'x', title: 't' });
    expect(credentials).toMatchObject({ status: 'ok', username: 'u1', password: 'secret-pass-77' });
    await transport([]).request([USER_KEY], '이유');
    expect(hits).toEqual(['POST /app-api/v1/keys.read', 'POST /app-api/v1/keys.request']);
  });

  it.each([
    ['forbidden', '설명 파일 keys에 없는 이름', 'HTTP 403'],
    ['unauthorized', '인증 거절', 'HTTP 401'],
    ['limited', '요청이 너무 잦음', 'HTTP 429'],
    ['broken', '하이브 앱 API 오류', 'HTTP 500'],
    ['garbled', '하이브의 답을 읽지 못함', ''],
  ] as const)('%s → 「키 없음」이 아니라 읽지 못한 까닭으로 던지고, 키를 청하지 않는다', async (next, reason, status) => {
    mode = next;
    hits.length = 0;
    const logs: string[] = [];
    const error = (await keysWith(logs, 0).credentials(LOGIN, CONTEXT).catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('하이브에서 키를 읽지 못했다');
    expect(error.message).toContain(reason);
    // 상태 숫자가 실리면 사이트의 차단·로그인 요구로 갈린다.
    expect(classifyFailure(error)).toBe('error');
    // 앞선 수집이 남긴 도달 지점(로그인 주소로 넘어감·401)이 있어도 같다.
    const reached = { dataKey: 'p', requestedUrl: 'http://x/members', finalUrl: 'http://x/signin' };
    expect(classifyFailure(error, [{ ...reached, statusCode: 200 }])).toBe('error');
    expect(classifyFailure(error, [{ ...reached, statusCode: 401 }])).toBe('error');
    expect(logs.join('\n')).toContain(status);
    expect(`${error.message}\n${logs.join('\n')}`).not.toContain('secret-pass-77');
    expect(hits).toEqual(['POST /app-api/v1/keys.read']);
  });

  it('하이브에 닿지 못해도 읽기 실패다', async () => {
    const down = createHiveKeysTransport({ HIVE_APP_API: 'http://127.0.0.1:1/app-api' }, () => undefined)!;
    await expect(down.read([USER_KEY], 'x')).rejects.toThrow('하이브에서 키를 읽지 못했다 — 하이브가 답하지 않음');
  });

  it('keys.read가 429를 한 번 준 뒤 값을 주면 로그인 자격이 나오고 키를 청하지 않는다', async () => {
    mode = 'ok';
    limitNext = 1;
    hits.length = 0;
    expect(await keysWith([]).credentials(LOGIN, CONTEXT)).toMatchObject({ status: 'ok', username: 'u1' });
    expect(hits).toEqual(['POST /app-api/v1/keys.read', 'POST /app-api/v1/keys.read']);
  });

  it('하이브가 정상으로 missing을 주면 키를 청하고, 청하기의 429는 부른 쪽을 붙잡지 않고 다시 보낸다', async () => {
    mode = 'absent';
    hits.length = 0;
    const keys = keysWith([]);
    expect(await keys.credentials(LOGIN, CONTEXT)).toEqual({ status: 'missing', missing: [USER_KEY, PASS_KEY] });
    expect(hits).toEqual(['POST /app-api/v1/keys.read', 'POST /app-api/v1/keys.request']);

    hits.length = 0;
    limitNext = 1;
    const started = Date.now();
    await transport([]).request([USER_KEY], '이유');
    expect(Date.now() - started).toBeLessThan(800);
    await sleep(1_500);
    expect(hits).toEqual(['POST /app-api/v1/keys.request', 'POST /app-api/v1/keys.request']);
  });

  it('로그인 수집 — keys.read가 429를 한 번 주면 성공하고, 끝내 못 읽으면 그 까닭으로 실패한다', async () => {
    const site = await startLoginSite();
    stored = { [USER_KEY]: SITE_USER, [PASS_KEY]: SITE_PASS };
    const profile = () => {
      const dir = mkdtempSync(join(tmpdir(), 'hk-p-'));
      dirs.push(dir);
      return dir;
    };
    const collect = (rateWaitMs?: number) =>
      executeWebCrawler({
        config: {
          title: '회원 상품',
          url: `${site.url}/members`,
          timeout: 4_000,
          maxConcurrency: 1,
          loginUrlPattern: 'signin',
          login: { usernameSelector: '#u', passwordSelector: '#p', submitSelector: '#go', ...LOGIN },
          collectionConfigs: [{ selector: 'li.item', contentType: 'CONTENT', dataName: '상품', dataKey: 'products', extractionSpecs: [{ selector: 'a.name', contentType: 'TEXT', dataName: '이름', dataType: 'STRING', dataKey: 'name' }] }],
        },
        loginKeys: keysWith([], rateWaitMs),
        browserOptions: { userDataDir: profile() },
      });
    try {
      mode = 'ok';
      limitNext = 1;
      hits.length = 0;
      expect((await collect())[0]!.extractions).toHaveLength(1);
      expect(hits).not.toContain('POST /app-api/v1/keys.request');

      mode = 'limited';
      hits.length = 0;
      await expect(collect(0)).rejects.toThrow('하이브에서 키를 읽지 못했다 — 요청이 너무 잦음');
      expect(hits).not.toContain('POST /app-api/v1/keys.request');
    } finally {
      await site.close();
    }
  }, 60_000);

  it('코어를 거친 로그인 수집 — 로그인 주소로 넘어가도 키를 못 읽으면 error이고, 하이브가 missing이면 login_required다', async () => {
    const site = await startLoginSite();
    const dir = mkdtempSync(join(tmpdir(), 'hk-a-'));
    dirs.push(dir);
    const app = new App({ dataDir: dir, env: { ...process.env, AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK: 'true' }, loginKeys: keysWith([], 0), notify: async () => undefined, log: () => undefined, coreEntry: CORE });
    const collect = async () => {
      const job = app.startSaved({ configName: 'members', save: false });
      await app.runner.idle();
      return app.getJob(job.id)!;
    };
    try {
      app.saveConfig('members', {
        title: '회원 상품',
        url: `${site.url}/members`,
        timeout: 4_000,
        loginUrlPattern: 'signin',
        login: { usernameSelector: '#u', passwordSelector: '#p', submitSelector: '#go', ...LOGIN },
        collectionConfigs: [{ selector: 'li.item', contentType: 'CONTENT', dataName: '상품', dataKey: 'products', extractionSpecs: [{ selector: 'a.name', contentType: 'TEXT', dataName: '이름', dataType: 'STRING', dataKey: 'name' }] }],
      });
      mode = 'limited';
      const unread = await collect();
      expect(unread.error).toContain('하이브에서 키를 읽지 못했다 — 요청이 너무 잦음');
      expect(unread.failureKind).toBe('error');

      mode = 'absent';
      expect((await collect()).failureKind).toBe('login_required');
    } finally {
      await app.close();
      await site.close();
    }
  }, 60_000);

  it('notify가 429를 한 번 주면 부른 쪽은 바로 이어 가고 그 알림은 결국 한 번 간다', async () => {
    const delivered: string[] = [];
    let limit = 1;
    const hive = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (limit-- > 0) return void res.writeHead(429, { 'retry-after': '2' }).end();
        delivered.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { title: string }).title);
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) => hive.listen(0, '127.0.0.1', resolve));
    const started = Date.now();
    await createNotifier({ HIVE_APP_API: `http://127.0.0.1:${(hive.address() as AddressInfo).port}` }, () => undefined)({ title: '끝', body: 'b', level: 'info' });
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(delivered).toEqual([]);
    await sleep(2_500);
    expect(delivered).toEqual(['끝']);
    await new Promise<void>((resolve) => hive.close(() => resolve()));
  });
});
