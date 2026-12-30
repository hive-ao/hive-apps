/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-21
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { BrowserOptions } from '@autocast/browser';
import { App } from '../src/app.js';
import { type CrawlExecutor } from '../src/job-runner.js';

const config = (extra: Record<string, unknown> = {}) => ({
  title: '시험',
  url: 'http://x/',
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

describe('수집 설정의 worker — 어느 PC에서 돌지', () => {
  let dir: string;
  let app: App | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'crawler-worker-'));
  });
  afterEach(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = async (cfg: Record<string, unknown>, execute: CrawlExecutor) => {
    app = new App({ dataDir: dir, env: {}, execute, notify: async () => undefined, log: () => undefined });
    app.saveConfig('a', cfg);
    const job = app.startSaved({ configName: 'a' });
    await app.runner.idle();
    return app.getJob(job.id)!;
  };

  it('화면에서 PC만 바꾸고 지우며, 선택자 등 나머지는 그대로다', () => {
    app = new App({ dataDir: dir, env: {}, notify: async () => undefined, log: () => undefined });
    app.saveConfig('a', config());
    app.setConfigWorker('a', ' w-sub ');
    expect(app.getConfigBody('a')).toMatchObject({ worker: 'w-sub', url: 'http://x/', title: '시험' });
    app.setConfigWorker('a', '');
    expect(app.getConfigBody('a')).not.toHaveProperty('worker');
    expect(() => app!.setConfigWorker('없음', 'w')).toThrow('저장된 설정이 없다');
  });

  it('worker를 안 주면 지금 길 그대로다 — 프로필 폴더를 넘기고 launcher는 안 바꾼다', async () => {
    const seen: { options: BrowserOptions; launcher: unknown }[] = [];
    await run(config({ browserOptions: { userDataDir: 'p1' } }), async (o) => {
      seen.push({ options: o.browserOptions, launcher: o.launcher });
      return [];
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.options.userDataDir).toContain('p1');
    expect(seen[0]!.launcher).toBeUndefined();
  });

  it('하이브 앱 API가 없으면 worker가 있는 수집은 까닭과 함께 실패한다(몰래 메인으로 돌지 않는다)', async () => {
    let ran = false;
    const job = await run(config({ worker: 'w-sub' }), async () => {
      ran = true;
      return [];
    });
    expect(ran).toBe(false);
    expect(job.state).toBe('failed');
    expect(job.error).toContain('w-sub');
  });
});
