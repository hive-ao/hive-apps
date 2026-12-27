/**
 * 릴리스 묶음과 화면 서버. 화면을 누르는 시험은 ui.test.mjs.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { release } from './harness.mjs';
import { startHive } from './hive.mjs';

let app, hive, origin, browser;

before(async () => {
  hive = await startHive();
  ({ app, origin } = hive);
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=document-user-activation-required'] });
});

after(async () => {
  await browser?.close();
  hive?.stop();
});

test('OS·아키텍처 여섯 벌이 체크섬과 함께 나온다', () => {
  const zips = readdirSync(release).filter((f) => f.endsWith('.zip'));
  assert.equal(zips.length, 6);
  for (const zip of zips) assert.match(readFileSync(join(release, `${zip}.sha256`), 'utf8'), new RegExp(`^[0-9a-f]{64}  ${zip}\\n$`));
});

test('node_modules 없이 뜬다', () => {
  assert.equal(existsSync(join(app.dir, 'node_modules')), false);
});

test('화면을 내고 낯선 출처는 거절한다', async () => {
  const at = (path, headers) => fetch(`http://127.0.0.1:${app.port}${path}`, { headers });
  assert.equal((await at('/')).status, 200);
  assert.equal((await at('/', { Origin: origin })).status, 200);
  for (const from of ['http://evil.example', 'null', `${origin}.evil.example`]) {
    assert.equal((await at('/', { Origin: from })).status, 403, from);
  }
  assert.equal((await at('/../hive-app.json')).status, 404);
});

test('대조: 누르지 않으면 이 브라우저는 소리를 막는다', async () => {
  const page = await browser.newPage();
  // evaluate는 사용자 동작으로 세므로 페이지 안 스크립트로 잰다.
  await page.goto('data:text/html,<script>document.title = new AudioContext().state</script>');
  assert.equal(await page.title(), 'suspended');
  await page.close();
});
