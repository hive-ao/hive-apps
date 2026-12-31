/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { App, PROFILE_DELETE_WARNING } from '../src/app.js';
import { createHiveCore } from '../src/hive-core.js';
import { startFakeHive } from './helpers/fake-hive.js';

/** 1MB 파일 하나를 둔 프로필 폴더를 만든다 — 크기는 1MB다. */
function makeProfile(dataDir: string, name: string): string {
  const dir = join(dataDir, 'profiles', name);
  mkdirSync(join(dir, 'Default'), { recursive: true });
  writeFileSync(join(dir, 'Default', 'Cookies'), Buffer.alloc(1024 * 1024, 'a'));
  return dir;
}

const input = (profile: string, extra: Partial<{ worker: string; size_mb: number; warning: string }> = {}) => ({ profile, worker: '', size_mb: 1, warning: PROFILE_DELETE_WARNING, ...extra });

describe('profile_delete — 이 PC(임시 데이터 폴더)', () => {
  let dir: string;
  let app: App;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'crawler-del-'));
    app = new App({ dataDir: dir, env: {}, notify: async () => undefined, log: () => undefined });
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('그 프로필 하나만 지우고 다른 프로필은 파일까지 그대로다. 프로필 안의 링크는 따라가지 않는다', async () => {
    const gone = makeProfile(dir, 'gone');
    const keep = makeProfile(dir, 'keep');
    symlinkSync(keep, join(gone, 'link'));
    await expect(app.profileDelete(input('gone'))).resolves.toEqual({ profile: 'gone', size_mb: 1, deleted: true });
    expect(existsSync(gone)).toBe(false);
    expect(readFileSync(join(keep, 'Default', 'Cookies'))).toHaveLength(1024 * 1024);
    await expect(app.listProfiles()).resolves.toEqual([{ profile: 'keep', size_mb: 1 }]);
  });

  it('잠금을 쥐고 있으면 app_busy로 남고, 놓으면 지워진다', async () => {
    const target = makeProfile(dir, 'busy');
    const release = app.runner.acquireProfile('', 'busy')!;
    await expect(app.profileDelete(input('busy'))).rejects.toMatchObject({ cause: 'app_busy' });
    expect(existsSync(target)).toBe(true);
    release();
    await app.profileDelete(input('busy'));
    expect(existsSync(target)).toBe(false);
  });

  it('경로 문자·앞 점·없는 이름·대소문자만 다른 이름·심볼릭 링크는 아무것도 지우지 않는다', async () => {
    const keep = makeProfile(dir, 'keep');
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'file'), 'x');
    symlinkSync(outside, join(dir, 'profiles', 'linked'));
    for (const name of ['..', '.hidden', 'a/b', '../keep', '']) await expect(app.profileDelete(input(name))).rejects.toMatchObject({ cause: 'invalid_config' });
    for (const name of ['nope', 'KEEP']) await expect(app.profileDelete(input(name))).rejects.toMatchObject({ cause: 'not_found' });
    await expect(app.profileDelete(input('linked', { size_mb: 0 }))).rejects.toThrow('심볼릭 링크');
    expect(existsSync(join(outside, 'file'))).toBe(true);
    expect(existsSync(join(keep, 'Default', 'Cookies'))).toBe(true);
  });

  it('size_mb나 warning이 다르면 지우지 않는다. 하이브 밖에서 worker를 주면 거절한다', async () => {
    const target = makeProfile(dir, 'keep');
    await expect(app.profileDelete(input('keep', { size_mb: 2 }))).rejects.toThrow('지금 크기는 1MB');
    await expect(app.profileDelete(input('keep', { warning: '지운다' }))).rejects.toThrow(PROFILE_DELETE_WARNING);
    await expect(app.profileDelete(input('keep', { worker: 'w-sub' }))).rejects.toThrow('HIVE_APP_API');
    expect(existsSync(target)).toBe(true);
  });
});

describe('profile_delete — 고른 워커(빌드한 코어)', () => {
  let root: string;
  let hive: Awaited<ReturnType<typeof startFakeHive>>;
  let app: App;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'crawler-del-hive-'));
    hive = await startFakeHive(root);
    app = new App({ dataDir: join(root, 'console'), env: hive.env, hive: createHiveCore(hive.env)!, notify: async () => undefined, log: () => undefined });
  });
  afterEach(async () => {
    await app.close();
    await hive.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('메인이 아닌 워커에 맡긴 삭제는 그 워커의 프로필만 지운다. worker가 비었거나 id면 PC 이름을 알려 준다', async () => {
    const main = makeProfile(join(root, 'core-data', 'w-main', 'crawler'), 'p');
    const sub = makeProfile(join(root, 'core-data', 'w-sub', 'crawler'), 'p');
    for (const worker of ['', 'w-sub']) await expect(app.profileDelete(input('p', { worker }))).rejects.toThrow('메인, 서브, 빈PC');
    expect(existsSync(sub)).toBe(true);
    await expect(app.profileDelete(input('p', { worker: '서브' }))).resolves.toEqual({ profile: 'p', worker: '서브', size_mb: 1, deleted: true });
    expect(existsSync(sub)).toBe(false);
    expect(existsSync(main)).toBe(true);
  });
});
