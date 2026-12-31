/**
 * 화면 시험이 쓰는 최소 Chrome 조종기. 의존 없이 DevTools 프로토콜로 창 없는 Chrome 을 띄운다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));

export async function openPage(t, url, { width = 1200, height = 900 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'desktop-player-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((resolve) => chrome.once('exit', resolve));
  t.after(async () => {
    chrome.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const port = await new Promise((resolve, reject) => {
    createInterface({ input: chrome.stderr }).on('line', (line) => {
      const found = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(line);
      if (found) resolve(found[1]);
    });
    chrome.once('exit', () => reject(new Error('Chrome 이 뜨지 않았다')));
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(targets.find((x) => x.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  const waiting = new Map();
  let serial = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++serial, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    socket.send(JSON.stringify({ id: serial, method, params }));
  });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });

  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  const text = () => run('document.body.innerText');
  const until = async (expression, what = expression) => {
    for (let i = 0; i < 600; i += 1) {
      if (await run(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`화면에서 ${what} 을 기다리다 시간이 지났다\n${await text()}`);
  };
  const seen = (words) => until(`document.body.innerText.includes(${JSON.stringify(words)})`, words);
  /** 보이는 글이나 aria-label 로 단추를 찾는다. */
  const button = (name) => `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(name)} || b.getAttribute('aria-label') === ${JSON.stringify(name)})`;
  const click = async (name) => {
    await until(`(() => { const b = ${button(name)}; return b && !b.disabled; })()`, `단추 ${name}`);
    await run(`${button(name)}.click()`);
  };
  const disabled = (name) => run(`${button(name)}?.disabled`);
  const select = (label, value) => run(`(() => { const s = document.querySelector('select[aria-label=${JSON.stringify(label)}]'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const open = async () => {
    await send('Page.navigate', { url });
    await until("document.querySelector('.note, .cols') !== null", '첫 화면');
  };
  await open();
  return { send, run, text, until, seen, click, disabled, select, open };
}
