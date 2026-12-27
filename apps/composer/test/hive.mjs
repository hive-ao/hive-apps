/**
 * 하이브 흉내 — 부모 화면(테마 토큰·맥락 받기)과, 접두 `/apps/composer`를 떼고 앱에 넘기는 역프록시.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { createServer, request } from 'node:http';
import { listen, startApp } from './harness.mjs';

const PARENT = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<style>
:root{--background:rgb(250, 251, 252);--foreground:rgb(20, 24, 40);--card:rgb(255, 255, 255);--popover:rgb(255, 255, 255);--primary:rgb(40, 80, 220);--primary-foreground:rgb(255, 255, 255);--muted:rgb(238, 240, 244);--muted-foreground:rgb(90, 96, 112);--border:rgb(216, 220, 228);--success:rgb(20, 120, 60);--destructive:rgb(190, 30, 40);--radius:.5rem}
.dark{--background:rgb(18, 20, 28);--foreground:rgb(240, 242, 248);--card:rgb(28, 31, 42);--popover:rgb(28, 31, 42);--primary:rgb(120, 150, 255);--primary-foreground:rgb(10, 12, 20);--muted:rgb(44, 48, 62);--muted-foreground:rgb(165, 172, 190);--border:rgb(60, 66, 84);--success:rgb(110, 210, 140);--destructive:rgb(255, 120, 120)}
body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh;height:100dvh}
</style>
<body><script>window.contexts=[];addEventListener('message',(e)=>{if(e.data?.type==='hive.chat-context')contexts.push(e.data)})</script><iframe src="/apps/composer/"></iframe>`;

export async function startHive() {
  let app;
  const server = createServer((req, res) => {
    if (!req.url.startsWith('/apps/composer/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PARENT);
    }
    const upstream = request({ host: '127.0.0.1', port: app.port, path: req.url.slice('/apps/composer'.length), method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  const origin = `http://127.0.0.1:${await listen(server)}`;
  app = await startApp(origin);

  return {
    app,
    origin,
    /** 화면이 아닌 쪽(세션)에서 곡을 읽고 고친다. */
    async api(method, path, body) {
      const res = await fetch(`http://127.0.0.1:${app.port}/ui/songs${path}`, {
        method,
        headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      return data;
    },
    stop() {
      server.closeAllConnections();
      server.close();
      app.stop();
    },
  };
}
