/**
 * 하이브 앱 API로 워커의 코어를 부르는 길 — 가짜 하이브가 빌드한 코어를 띄운다(실제 Chrome).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-30
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { App } from '../src/app.js';
import { CoreClient } from '../src/core-transport.js';
import type { ToCore } from '../src/core/protocol.js';
import { createHiveCore } from '../src/hive-core.js';
import { startFakeHive } from './helpers/fake-hive.js';
import { startTestSite } from './helpers/test-site.js';

jest.setTimeout(90_000);

describe('앱 API 코어 통로 (가짜 하이브·빌드한 코어·실제 Chrome)', () => {
  let root: string;
  let hive: Awaited<ReturnType<typeof startFakeHive>>;
  let site: Awaited<ReturnType<typeof startTestSite>>;
  let app: App;

  const config = (extra: Record<string, unknown> = {}) => ({
    title: '시험',
    url: `${site.url}/`,
    collectionConfigs: [
      {
        selector: 'li.item',
        contentType: 'CONTENT',
        dataName: '상품',
        dataKey: 'products',
        extractionSpecs: [
          { selector: 'a.name', contentType: 'TEXT', dataName: '이름', dataType: 'STRING', dataKey: 'name' },
          { selector: 'a.file', contentType: 'FILE', dataName: '첨부', dataType: 'STRING', dataKey: 'attach', attribute: 'href', download: true },
        ],
      },
    ],
    ...extra,
  });
  const client = () =>
    new CoreClient({
      transport: createHiveCore(hive.env, () => undefined, { retryEveryMs: 20 })!.transport('w-main'),
      hello: () => ({ allowPrivateNetwork: true, outbound: { pauses: null, hosts: null } }),
      answer: async () => undefined,
      loginFailed: () => undefined,
      paused: () => undefined,
      profileClosed: () => undefined,
    });
  const run = async (name: string) => {
    const job = app.startSaved({ configName: name, save: true });
    await app.runner.idle();
    return app.getJob(job.id)!;
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'crawler-hive-'));
    hive = await startFakeHive(root);
    site = await startTestSite();
    const env = { ...hive.env, AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK: 'true' };
    app = new App({ env, notify: async () => undefined, log: () => undefined, hive: createHiveCore(env, () => undefined, { retryEveryMs: 20 })! });
  });
  afterEach(async () => {
    await app.close();
    await hive.close();
    await site.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('메인과 서브 워커가 같은 행을 내고, 파일은 앱 데이터에 오며, 통로와 임시 파일은 남지 않는다', async () => {
    app.saveConfig('main', config());
    app.saveConfig('sub', config({ worker: '서브', browserOptions: { userDataDir: 'p1' } }));
    const rows = [];
    for (const name of ['main', 'sub']) {
      const job = await run(name);
      expect(job.error).toBeNull();
      const data = app.readFullResult(job.id)!.collections[0]!.data as { name: string; attach_localPath: string }[];
      for (const row of data) expect(row.attach_localPath.startsWith(join(app.dataDir, 'downloads', job.id)) && existsSync(row.attach_localPath)).toBe(true);
      rows.push(data.map((row) => row.name));
    }
    expect(rows[1]).toEqual(rows[0]);
    await app.close();
    expect(hive.opened).toEqual(['w-main', 'w-sub']);
    // 프로필은 고른 워커의 코어 데이터에 생긴다.
    expect(existsSync(join(root, 'core-data', 'w-sub', 'crawler', 'profiles', 'p1'))).toBe(true);
    expect(existsSync(join(root, 'core-data', 'w-main', 'crawler', 'profiles', 'p1'))).toBe(false);
    expect(existsSync(join(hive.appData, 'core-files'))).toBe(false);
    expect(hive.running()).toBe(0);
    expect(hive.workDirs()).toBe(0);
    expect(readdirSync(join(app.dataDir, 'tmp'))).toEqual([]);
    app = new App({ env: hive.env, notify: async () => undefined, log: () => undefined });
  });

  it('결과 파일과 받은 파일은 core.get 한 번으로 가져온다', async () => {
    app.saveConfig('a', config());
    expect((await run('a')).error).toBeNull();
    expect(hive.gets.map((paths) => paths.length)).toEqual([3]);
  });

  it('도는 중에 링크가 끊겼다 이어지면 수집이 이어져 끝난다', async () => {
    app.saveConfig('a', config({ url: `${site.url}/slow?ms=1500` }));
    const job = app.startSaved({ configName: 'a', save: true });
    setTimeout(() => hive.dropLink(15), 700);
    await app.runner.idle();
    expect(app.getJob(job.id)!.error).toBeNull();
  });

  it('통로가 닫히면 까닭과 함께 실패하고, 다음 수집은 새 통로로 된다', async () => {
    app.saveConfig('slow', config({ url: `${site.url}/slow?ms=5000` }));
    app.saveConfig('a', config());
    const job = app.startSaved({ configName: 'slow' });
    setTimeout(() => hive.killCores(), 1500);
    await app.runner.idle();
    expect(app.getJob(job.id)).toMatchObject({ state: 'failed', error: '코어가 끝났다' });
    expect((await run('a')).error).toBeNull();
    expect(hive.opened).toEqual(['w-main', 'w-main']);
  });

  it('코어를 쓸 수 없는 워커를 고른 수집은 하이브의 까닭으로 실패하고 다른 워커로 옮기지 않는다', async () => {
    app.saveConfig('a', config({ worker: 'w-bare' }));
    expect(await run('a')).toMatchObject({ state: 'failed', error: '그 워커에 코어가 깔려 있지 않다: 빈PC' });
    expect(hive.opened).toEqual([]);
  });

  it('시험 수집은 설정의 워커에서 돈다', async () => {
    expect((await app.tryCrawl({ config: config({ worker: 'w-sub' }) })).rows_total).toBe(3);
    expect(hive.opened).toEqual(['w-sub']);
  });

  it('프로필 동작은 고른 워커의 코어로 가고, 닫으면 통로도 닫는다', async () => {
    const session = await app.profileOpen({ profile: 'p1', worker: '서브', url: `${site.url}/login` });
    expect(await app.profileAct(session.profile_session_id, { act: 'read' })).toMatchObject({ title: '로그인' });
    expect((await app.listProfiles('w-sub')).map((p) => p.profile)).toEqual(['p1']);
    await app.profileClose(session.profile_session_id);
    await app.close();
    expect(hive.opened).toEqual(['w-sub']);
    expect(hive.running()).toBe(0);
    app = new App({ env: hive.env, notify: async () => undefined, log: () => undefined });
  });

  it('코어가 모르는 줄로 끝나면 그 까닭이 실패 글에 실린다', async () => {
    const core = client();
    await expect(core.run({ type: '모름', id: 'x' } as unknown as Extract<ToCore, { type: 'profile_list' }>)).rejects.toThrow('코어가 끝났다: 모르는 통로 줄이다: 모름');
    await core.close();
  });

  it('다른 코어가 알린 멈춘 사이트를 이미 떠 있는 코어도 부르지 않는다', async () => {
    const core = client();
    // 통로를 열어 둔다.
    await core.run({ type: 'profile_list', id: 'first' });
    // 문서용 대역 주소(TEST-NET) — 내 PC 주소는 외부 접속 관문을 거치지 않는다.
    core.tell({ type: 'paused', host: '203.0.113.7', until: Date.now() + 60_000, reason: 'RATE_LIMITED' });
    const tried = { ...config({ url: 'http://203.0.113.7/' }), timeout: 10_000, maxConcurrency: 1 };
    await expect(core.run({ type: 'try', id: 't', config: tried as never, profile: 'try' })).rejects.toThrow(/203\.0\.113\.7.*(멈|RATE_LIMITED|paused)/s);
    expect(hive.opened).toEqual(['w-main']);
    await core.close();
  });
});
