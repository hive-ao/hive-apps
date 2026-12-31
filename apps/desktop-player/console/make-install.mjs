#!/usr/bin/env node
/**
 * 설치 폴더를 만든다(하이브 개발 빌드의 폴더 설치용). 코어가 아직 없으면 콘솔만 담는다.
 *
 * 사용: node console/make-install.mjs [빌드 표] — 뒤이어 `hivectl app install <찍힌 폴더> [--replace]`
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(app, 'dist', 'desktop-player');
const arch = process.arch === 'x64' ? 'amd64' : process.arch;
const core = join(out, 'core', `${process.platform}-${arch}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(app, 'hive-app.json'), join(out, 'hive-app.json'));
cpSync(join(app, 'console'), join(out, 'console'), { recursive: true, filter: (path) => !path.endsWith('make-install.mjs') });
cpSync(join(app, 'ui'), join(out, 'ui'), { recursive: true });

if (existsSync(join(app, 'core', 'core.mjs'))) {
  mkdirSync(core, { recursive: true });
  cpSync(join(app, 'core'), core, { recursive: true });
  chmodSync(join(core, 'core.mjs'), 0o755);
  if (process.platform === 'darwin') execFileSync(join(app, 'hand', 'build.sh'), [core, process.argv[2] ?? 'dev'], { stdio: ['ignore', 2, 2] });
} else {
  process.stderr.write('core/core.mjs 가 없어 콘솔만 담았다\n');
}
console.log(out);
