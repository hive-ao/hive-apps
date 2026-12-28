/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { App } from '../src/app.js';
import { CoreClient, type CoreEvents, type CoreTransport } from '../src/core-transport.js';
import { APP_VERSION, PROTOCOL, type ToCore } from '../src/core/protocol.js';
import { startTestSite } from './helpers/test-site.js';

/** 빌드한 코어 — `pnpm build` 뒤에 있다. */
const CORE = join(__dirname, '..', 'dist', 'core', 'main.js');

describe('코어 통로 관리 (통로 대역)', () => {
  const links: { events: CoreEvents; sent: ToCore[]; closed: boolean }[] = [];
  const released: string[] = [];
  const transport: CoreTransport = (events) => {
    const link = { events, sent: [] as ToCore[], closed: false };
    links.push(link);
    return {
      send: (message) => {
        link.sent.push(message);
        if (message.type === 'hello') queueMicrotask(() => events.message({ type: 'ready', protocol: PROTOCOL, version: APP_VERSION }));
      },
      take: async () => undefined,
      close: async () => void (link.closed = true),
    };
  };
  const client = () =>
    new CoreClient({
      transport,
      hello: () => ({ allowPrivateNetwork: false, outbound: { pauses: null, hosts: null } }),
      answer: async () => undefined,
      loginFailed: () => undefined,
      paused: () => undefined,
      profileClosed: (id) => void released.push(id),
    });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    links.length = 0;
    released.length = 0;
  });

  it('함께 도는 일은 통로 하나를 쓰고, 마지막 일을 다 받으면 닫는다', async () => {
    const core = client();
    const a = core.run({ type: 'profile_list', id: 'a' });
    const b = core.run({ type: 'profile_list', id: 'b' });
    await tick();
    expect(links).toHaveLength(1);
    links[0]!.events.message({ type: 'done', id: 'a' });
    links[0]!.events.message({ type: 'done', id: 'b' });
    await Promise.all([a, b]);
    core.release('a');
    await tick();
    expect(links[0]!.closed).toBe(false);
    core.release('b');
    await tick();
    expect(links[0]!.sent.filter((m) => m.type === 'collected')).toHaveLength(2);
    expect(links[0]!.closed).toBe(true);
  });

  it('통로가 끊기면 기다리던 일은 까닭과 함께 실패하고 열린 세션은 닫힌 것이 되며, 다음 일은 새 통로를 연다', async () => {
    const core = client();
    const open = core.run({ type: 'profile_open', id: 'o', profile: 'p' });
    await tick();
    links[0]!.events.message({ type: 'done', id: 'o', value: { profile_session_id: 's1', idle_close_minutes: 10 } });
    await open;
    core.release('o');
    const running = core.run({ type: 'profile_list', id: 'a' });
    await tick();
    links[0]!.events.closed('신호 SIGKILL');
    await expect(running).rejects.toThrow('코어 프로세스가 끝났다(신호 SIGKILL)');
    expect(released).toEqual(['s1']);
    void core.run({ type: 'profile_list', id: 'b' }).catch(() => undefined);
    await tick();
    expect(links).toHaveLength(2);
    await core.close();
  });
});

describe('코어를 자식 프로세스로 돈다 (빌드한 코어·실제 Chrome)', () => {
  let dir: string;
  let app: App;
  let site: Awaited<ReturnType<typeof startTestSite>>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'crawler-core-'));
    site = await startTestSite();
    app = new App({ dataDir: dir, env: { ...process.env, AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK: 'true' }, notify: async () => undefined, log: () => undefined, coreEntry: CORE });
  });
  afterEach(async () => {
    await app.close();
    await site.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('남기는 수집의 결과와 받은 파일이 데이터 폴더에 오고, 코어의 임시 폴더는 남지 않는다', async () => {
    app.saveConfig('a', {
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
    });
    const job = app.startSaved({ configName: 'a', save: true });
    await app.runner.idle();
    expect(app.getJob(job.id)!.error).toBeNull();
    const row = app.readFullResult(job.id)!.collections[0]!.data[0] as { attach_localPath: string };
    expect(row.attach_localPath.startsWith(join(dir, 'downloads', job.id))).toBe(true);
    expect(existsSync(row.attach_localPath)).toBe(true);
    await app.close();
    expect(readdirSync(join(dir, 'tmp')).filter((name) => name.startsWith('core-'))).toEqual([]);
    app = new App({ dataDir: dir, env: {}, notify: async () => undefined, log: () => undefined });
  });
});
