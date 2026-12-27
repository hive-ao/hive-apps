/**
 * 화면 서버 — 127.0.0.1에서만 듣고, 정해 둔 화면 파일만 낸다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

const FILES: Record<string, { name: string; type: string }> = {
  "/": { name: "index.html", type: "text/html; charset=utf-8" },
  "/main.js": { name: "main.js", type: "text/javascript; charset=utf-8" },
};

export interface ScreenOptions {
  port: number;
  /** 하이브 화면의 출처. 요청에 Origin이 실려 있으면 이 값과 같아야 받는다. */
  origin?: string;
  uiDir: string;
}

export function startScreen({ port, origin, uiDir }: ScreenOptions): Promise<Server> {
  const server = createServer(async (req, res) => {
    const reply = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const text = (status: number, message: string) => reply(status, "text/plain; charset=utf-8", message);

    const from = req.headers.origin;
    if (from !== undefined && from !== origin) return text(403, "허락하지 않은 출처다");
    if (req.method !== "GET" && req.method !== "HEAD") return text(405, "허락하지 않은 메서드다");

    const file = FILES[(req.url ?? "/").split("?")[0]!];
    if (!file) return text(404, "없는 주소다");
    try {
      reply(200, file.type, await readFile(join(uiDir, file.name)));
    } catch (e) {
      console.error(e);
      text(500, "화면 파일을 읽지 못했다");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
