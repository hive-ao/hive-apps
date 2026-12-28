/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { App } from '../src/app.js';
import type { CrawlExecutor } from '../src/job-runner.js';
import { createCrawlerMcpServer } from '../src/mcp-server.js';
import { startTestSite } from './helpers/test-site.js';

const collection = (extra: Record<string, unknown> = {}) => ({
  selector: 'li.item',
  contentType: 'CONTENT',
  dataName: '상품',
  dataKey: 'products',
  extractionSpecs: [{ selector: 'a.name', contentType: 'TEXT', dataName: '이름', dataType: 'STRING', dataKey: 'name' }],
  ...extra,
});
const config = (url: string, ...collectionConfigs: Record<string, unknown>[]) => ({ title: '조회', url, timeout: 20_000, maxConcurrency: 1, collectionConfigs });

async function connect(app: App) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createCrawlerMcpServer(app).connect(serverSide);
  const client = new Client({ name: 't', version: '1' });
  await client.connect(clientSide);
  return async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> => // eslint-disable-line @typescript-eslint/no-explicit-any
    JSON.parse(((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]!.text);
}

const STATUS = { name: 'status', label: '상태', type: 'select', value: '지연' };

describe('result_page의 form_state — 실제 브라우저', () => {
  let dir: string;
  let app: App;
  let site: Awaited<ReturnType<typeof startTestSite>>;
  let call: Awaited<ReturnType<typeof connect>>;
  const previous = process.env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK;

  beforeAll(async () => {
    process.env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK = 'true';
    site = await startTestSite();
    dir = mkdtempSync(join(tmpdir(), 'crawler-form-'));
    app = new App({ dataDir: dir, env: {}, notify: async () => undefined, log: () => undefined });
    call = await connect(app);
  });
  afterAll(async () => {
    await app.close();
    await site.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK;
    else process.env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK = previous;
  });

  const run = async (tool: 'collect' | 'collect_save', cfg: Record<string, unknown>) => {
    app.saveConfig('f', cfg);
    const { job_id } = await call(tool, { config_id: 'f', ...(tool === 'collect_save' ? { retention_days: 1 } : {}) });
    await app.runner.idle();
    return job_id as string;
  };
  const page = (job_id: string, offset = 0) => call('result_page', { job_id, offset, limit: 2 });

  it('스크립트가 바꾼 값을 모든 쪽에 낸다(휘발·저장)', async () => {
    for (const tool of ['collect', 'collect_save'] as const) {
      const id = await run(tool, config(`${site.url}/filter`, collection({ captureFormState: true })));
      expect((await page(id)).form_state).toEqual([STATUS]);
      expect(await page(id, 2)).toMatchObject({ offset: 2, rows: [{ name: '감' }], form_state: [STATUS] });
    }
  });

  it('안 준 수집의 답에는 form_state 칸이 없다', async () => {
    const id = await run('collect', config(`${site.url}/filter`, collection()));
    expect(Object.keys(await page(id)).sort()).toEqual(['job_id', 'offset', 'ok', 'rows', 'rows_total']);
  });

  it('조건 칸이 없는 화면은 빈 배열이다', async () => {
    const id = await run('collect', config(`${site.url}/`, collection({ captureFormState: true })));
    expect((await page(id)).form_state).toEqual([]);
  });

  it('config_schema의 수집 칸에 captureFormState와 설명이 있다', async () => {
    const { schema } = await call('config_schema');
    expect(schema.properties.collectionConfigs.items.properties.captureFormState.description).toContain('조회 조건');
  });
});

describe('result_page의 form_state — 수집 여럿', () => {
  const field = (name: string, value: string) => ({ name, label: '', type: 'text', value });
  const result = (dataKey: string, formState?: unknown[]) => ({ dataName: '상품', dataKey, createdAt: new Date(), contentType: 'CONTENT', extractions: [[{ contentType: 'TEXT', dataKey: 'name', dataName: '이름', dataType: 'STRING', dataValue: '사과' }]], ...(formState === undefined ? {} : { formState }) });
  const fake: CrawlExecutor = async () => [result('a', [field('q', '1'), field('p', '2')]), result('b'), result('c', [field('q', '1'), field('q', '3')])] as never;

  it('수집 순서대로 잇고 네 값이 같은 항목은 하나만 둔다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crawler-form-'));
    const app = new App({ dataDir: dir, env: {}, execute: fake, notify: async () => undefined, log: () => undefined });
    try {
      const call = await connect(app);
      app.saveConfig('m', config('http://127.0.0.1/', collection({ dataKey: 'a' }), collection({ dataKey: 'b' }), collection({ dataKey: 'c' })));
      const { job_id } = await call('collect', { config_id: 'm' });
      await app.runner.idle();
      expect((await call('result_page', { job_id, offset: 0, limit: 10 })).form_state).toEqual([field('q', '1'), field('p', '2'), field('q', '3')]);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
