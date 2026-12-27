/**
 * 릴리스 묶음과 화면.
 * 화면은 하이브처럼 같은 출처의 `/apps/composer/` iframe으로 열어 설치된 Chrome에서 누른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { listen, release, startApp } from './harness.mjs';

let app, hive, origin, browser;

before(async () => {
  // 하이브의 역프록시 흉내 — 접두 `/apps/composer`를 떼고 앱에 넘긴다.
  hive = createServer((req, res) => {
    if (!req.url.startsWith('/apps/composer/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><link rel="icon" href="data:,"><body style="margin:0"><iframe src="/apps/composer/" style="border:0;width:100vw;height:100vh"></iframe>');
    }
    const upstream = request({ host: '127.0.0.1', port: app.port, path: req.url.slice('/apps/composer'.length), method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    req.pipe(upstream);
  });
  origin = `http://127.0.0.1:${await listen(hive)}`;
  app = await startApp(origin);
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=document-user-activation-required'] });
});

after(async () => {
  await browser?.close();
  hive?.closeAllConnections();
  hive?.close();
  app?.stop();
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

for (const width of [1440, 390]) {
  test(`같은 출처 iframe에서 단추를 누르면 소리가 난다 (${width}px)`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    try {
      await page.goto(origin);
      const frame = page.frameLocator('iframe');
      await frame.getByRole('button', { name: '소리 시험' }).click();
      const result = frame.locator('#result');
      await result.filter({ hasText: 'RMS' }).waitFor({ timeout: 10_000 });
      const text = await result.textContent();
      const [, state, rms] = text.match(/^AudioContext (\w+) · RMS ([\d.]+)$/);
      assert.equal(state, 'running');
      assert.ok(Number(rms) > 0, text);
      const overflow = await frame.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.equal(overflow, 0, '가로로 넘치지 않아야 한다');
      assert.deepEqual(errors, []);
      if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `composer-${width}.png`) });
    } finally {
      await page.close();
    }
  });
}
