#!/usr/bin/env node
/**
 * 하이브 「앱 묶음」을 만든다 — 서버와 화면을 node만으로 도는 파일로 번들하고 hive-app.json과 함께
 * `dist/release/composer-<os>-<arch>.zip`(+ `.sha256`)로 묶는다. 내용은 OS마다 같다.
 *
 * 사용법: node pack.mjs [--version 1.2.3]
 *   버전 우선순위: --version → 환경 변수 RELEASE_VERSION → GITHUB_REF_NAME(태그 `composer-v1.2.3`) → hive-app.json.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const stageDir = join(root, 'dist', 'hive-app');
const outDir = join(root, 'dist', 'release');
const OSES = ['darwin', 'linux', 'windows'];
const ARCHES = ['arm64', 'amd64'];

/** 태그 이름(`composer-v1.2.3`)이나 버전 문자열에서 접두를 뗀다. 버전 꼴이 아니면 undefined. */
function normalizeVersion(raw) {
  const v = (raw ?? '').trim().replace(/^(composer-)?v/, '');
  return /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(v) ? v : undefined;
}

const manifest = JSON.parse(readFileSync(join(root, 'hive-app.json'), 'utf8'));
const flag = process.argv.indexOf('--version');
const version =
  normalizeVersion(flag >= 0 ? process.argv[flag + 1] : undefined) ??
  normalizeVersion(process.env.RELEASE_VERSION) ??
  normalizeVersion(process.env.GITHUB_REF_NAME) ??
  manifest.version;

rmSync(stageDir, { recursive: true, force: true });
rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(stageDir, 'ui'), { recursive: true });
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(root, 'src', 'main.ts')],
  outfile: join(stageDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // 번들 안 CJS 의존성이 require를 쓴다.
  banner: { js: "import{createRequire as __hiveCreateRequire}from'node:module';const require=__hiveCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});
await build({
  entryPoints: [join(root, 'src', 'ui', 'main.ts')],
  outfile: join(stageDir, 'ui', 'main.js'),
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  logLevel: 'warning',
});
copyFileSync(join(root, 'src', 'ui', 'index.html'), join(stageDir, 'ui', 'index.html'));
cpSync(join(root, 'samples'), join(stageDir, 'ui', 'samples'), { recursive: true });
writeFileSync(join(stageDir, 'hive-app.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);

const zipper = join(root, '..', '..', 'scripts', 'zip-bundle.py');
for (const os of OSES) {
  for (const arch of ARCHES) {
    const r = spawnSync('python3', [zipper, stageDir, join(outDir, `${manifest.id}-${os}-${arch}.zip`)], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('묶음을 만들지 못했다');
  }
}
console.log(`묶음 ${OSES.length * ARCHES.length}개를 만들었다 (version ${version}): ${outDir}`);
