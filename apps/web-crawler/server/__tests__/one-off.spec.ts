/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-20
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { App } from '../src/app.js';
import type { CrawlExecutor } from '../src/job-runner.js';
import { startHttpServer } from '../src/http-server.js';
import { createCrawlerMcpServer } from '../src/mcp-server.js';
import type { Notification } from '../src/notify.js';

const config = (extra: Record<string, unknown> = {}) => ({
  title: '일회용',
  url: 'http://127.0.0.1/fixed',
  timeout: 20_000,
  maxConcurrency: 1,
  collectionConfigs: [
    {
      selector: 'li.item',
      contentType: 'CONTENT',
      dataName: '상품',
      dataKey: 'products',
      extractionSpecs: [{ selector: 'a.name', contentType: 'TEXT', dataName: '이름', dataType: 'STRING', dataKey: 'name' }],
    },
  ],
  ...extra,
});
const rows = (n: number) => Array.from({ length: n }, (_, i) => [{ contentType: 'TEXT', dataKey: 'name', dataName: '이름', dataType: 'STRING', dataValue: `상품-${i}` }]);
// 제목이 「빈 수집」이면 0행 — 실패로 끝나는 길이다.
const fake: CrawlExecutor = async ({ config: c }) => [{ dataName: '상품', dataKey: 'products', createdAt: new Date(), contentType: 'CONTENT', extractions: rows(c.title === '빈 수집' ? 0 : 3) }] as never;

describe('일회용 수집 — 저장하지 않은 설정 본문으로 collect', () => {
  let dir: string;
  let app: App;
  let notices: Notification[];
  let client: Client;
  let call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeEach(async () => {
    notices = [];
    dir = mkdtempSync(join(tmpdir(), 'crawler-oneoff-'));
    app = new App({ dataDir: dir, env: {}, execute: fake, notify: async (n) => void notices.push(n), log: () => undefined });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createCrawlerMcpServer(app).connect(serverSide);
    client = new Client({ name: 't', version: '1' });
    await client.connect(clientSide);
    call = async (name, args = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]!.text);
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('config 본문으로 연 collect가 설정을 저장하지 않고 done까지 가며 job_result로 행을 읽는다', async () => {
    const started = await call('collect', { config: config() });
    expect(started).toMatchObject({ state: 'queued', saved: false, one_off: true });
    await app.runner.idle();
    expect(await call('job_status', { job_id: started.job_id })).toMatchObject({ state: 'done' });
    expect(await call('job_result', { job_id: started.job_id })).toMatchObject({ ok: true, rows_total: 3 });
    expect(app.store.listConfigs()).toEqual([]);
  });

  it('설정의 saveResult가 켜져 있어도 결과를 남기지 않는다', async () => {
    const started = await call('collect', { config: config({ saveResult: true }) });
    expect(started.saved).toBe(false);
    await app.runner.idle();
  });

  it('저장된 설정 collect(config_id)는 그대로 돈다', async () => {
    app.saveConfig('a', config());
    const started = await call('collect', { config_id: 'a' });
    expect(started.one_off).toBeUndefined();
    await app.runner.idle();
    expect(await call('job_status', { job_id: started.job_id })).toMatchObject({ state: 'done' });
  });

  it('config_id와 config 둘 다·둘 다 없음·틀린 본문은 입력 오류다', async () => {
    app.saveConfig('a', config());
    expect(await call('collect', { config_id: 'a', config: config() })).toMatchObject({ ok: false });
    expect(await call('collect', {})).toMatchObject({ ok: false });
    expect(await call('collect', { config: { title: 'x' } })).toMatchObject({ ok: false });
  });

  it.each([
    ['config', {}],
    ['config', { notify: true }],
    ['config_id', {}],
  ])('collect(%s, %j)는 끝·실패를 1건씩 알린다', async (way, extra) => {
    for (const title of ['일회용', '빈 수집']) {
      app.saveConfig('a', config({ title }));
      const target = way === 'config' ? { config: config({ title }) } : { config_id: 'a' };
      const started = await call('collect', { ...target, ...extra });
      await app.runner.idle();
      const status = await call('job_status', { job_id: started.job_id });
      if (title === '일회용') expect(notices).toEqual([{ title: '수집 끝: 일회용', body: `3행 — 작업 ${started.job_id}`, level: 'info' }]);
      else expect(notices).toEqual([{ title: '수집 실패(structure_changed): 빈 수집', body: `${status.message} — 작업 ${started.job_id}`, level: 'error' }]);
      notices.length = 0;
    }
  });

  it.each(['config', 'config_id'])('collect(%s)에 notify:false면 알림 없이 같은 상태·행을 낸다', async (way) => {
    app.saveConfig('a', config());
    const target = way === 'config' ? { config: config() } : { config_id: 'a' };
    const done = await call('collect', { ...target, notify: false });
    await app.runner.idle();
    expect(await call('job_status', { job_id: done.job_id })).toMatchObject({ state: 'done' });
    expect(await call('result_page', { job_id: done.job_id, offset: 0, limit: 10 })).toMatchObject({ ok: true, rows: [{ name: '상품-0' }, { name: '상품-1' }, { name: '상품-2' }] });

    app.saveConfig('a', config({ title: '빈 수집' }));
    const failed = await call('collect', { ...(way === 'config' ? { config: config({ title: '빈 수집' }) } : { config_id: 'a' }), notify: false });
    await app.runner.idle();
    expect(await call('job_status', { job_id: failed.job_id })).toMatchObject({ state: 'failed', cause: 'structure_changed' });
    expect(notices).toEqual([]);
  });

  it('collect의 notify가 boolean이 아니면 입력 오류고 작업을 만들지 않는다', async () => {
    const out = (await client.callTool({ name: 'collect', arguments: { config: config(), notify: 'false' } })) as { isError?: boolean; content: { text: string }[] };
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toContain('notify');
    expect(app.listJobs()).toEqual([]);
  });

  it('HTTP oneoff·saved도 notify를 받고, boolean이 아니면 400이다', async () => {
    app.saveConfig('a', config());
    const http = await startHttpServer(app, 0, () => undefined);
    const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${http.port}${path}`, { method: 'POST', body: JSON.stringify(body) });
    try {
      for (const [path, body] of [
        ['/v1/crawls/oneoff', { config: config() }],
        ['/v1/crawls/saved', { configName: 'a' }],
      ] as const) {
        expect((await post(path, { ...body, notify: 'false' })).status).toBe(400);
        expect((await post(path, { ...body, notify: false })).status).toBe(202);
        await app.runner.idle();
        expect(notices).toEqual([]);
        expect((await post(path, body)).status).toBe(202);
        await app.runner.idle();
        expect(notices).toHaveLength(1);
        notices.length = 0;
      }
      expect(app.listJobs()).toHaveLength(4);
    } finally {
      await http.close();
    }
  });
});
