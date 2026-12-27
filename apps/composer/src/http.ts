/**
 * 화면 서버 — 127.0.0.1에서만 듣는다. 정해 둔 화면 파일과 곡 API(`/ui/…`)만 낸다.
 *
 * - GET  /samples/<악기 음원>.mp3
 * - GET  /ui/songs · POST /ui/songs
 * - GET  /ui/songs/:id[?version&section_id&track_id] · DELETE /ui/songs/:id
 * - POST /ui/songs/:id/update · /ui/songs/:id/revert · /ui/songs/:id/sections/:section_id
 * - GET  /ui/songs/:id/check · /versions · /midi[?version]
 * - GET  /ui/events — 곡이 바뀔 때마다 `data: {song_id, version, deleted?}` (SSE)
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { Action } from "@hive/app-sdk";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { BadInput, checkSong, NotFound, StaleVersion, writeMidi, type SongStore } from "./core/index.js";

const FILES: Record<string, { name: string; type: string }> = {
  "/": { name: "index.html", type: "text/html; charset=utf-8" },
  "/main.js": { name: "main.js", type: "text/javascript; charset=utf-8" },
};

/** 음원 파일 이름 — 폴더를 벗어나는 글자는 받지 않는다. */
const SAMPLE = /^\/samples\/([a-z]+-\d+-\d+\.mp3)$/;

const MAX_BODY = 5 * 1024 * 1024;
const PING_MS = 25_000;

export interface ScreenOptions {
  port: number;
  /** 하이브 화면의 출처. 요청에 Origin이 실려 있으면 이 값과 같아야 받는다. */
  origin?: string;
  uiDir: string;
  store: SongStore;
  actions: Record<string, Action>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  // 다른 사이트의 폼 전송은 이 형식을 실을 수 없다.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Content-Type은 application/json이어야 한다");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "본문이 너무 크다");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "본문이 JSON이 아니다");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "본문은 JSON 객체여야 한다");
  return body as Record<string, unknown>;
}

export function startScreen({ port, origin, uiDir, store, actions }: ScreenOptions): Promise<Server> {
  const call = (name: string, args: Record<string, unknown>) => actions[name]!.handler(args, {});

  const events = new Set<ServerResponse>();
  store.onChange((change) => {
    for (const res of events) res.write(`data: ${JSON.stringify(change)}\n\n`);
  });
  const ping = setInterval(() => {
    for (const res of events) res.write(": ping\n\n");
  }, PING_MS);
  ping.unref();

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const reply = (status: number, type: string, body: string | Uint8Array, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const json = (body: unknown, status = 200) => reply(status, "application/json; charset=utf-8", JSON.stringify(body));

    const from = req.headers.origin;
    if (from !== undefined && from !== origin) throw new HttpError(403, "허락하지 않은 출처다");

    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method === "HEAD" ? "GET" : req.method;
    const file = FILES[url.pathname];
    if (file && method === "GET") return reply(200, file.type, await readFile(join(uiDir, file.name)));

    const sample = SAMPLE.exec(url.pathname)?.[1];
    if (sample && method === "GET") {
      const body = await readFile(join(uiDir, "samples", sample)).catch(() => undefined);
      if (!body) throw new HttpError(404, "없는 음원이다");
      return reply(200, "audio/mpeg", body, { "Cache-Control": "max-age=3600" });
    }

    if (url.pathname === "/ui/events" && method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": ready\n\n");
      events.add(res);
      res.on("close", () => events.delete(res));
      return;
    }

    const [, root, songs, songId, verb, sectionId, extra] = url.pathname.split("/");
    if (root !== "ui" || songs !== "songs" || extra !== undefined || (sectionId !== undefined && verb !== "sections")) {
      throw new HttpError(404, "없는 주소다");
    }
    const query: Record<string, unknown> = Object.fromEntries(url.searchParams);
    if (query.version !== undefined) query.version = Number(query.version);

    if (songId === undefined) {
      if (method === "GET") return json(await call("song_list", {}));
      if (method === "POST") return json(await call("song_create", await readJson(req)));
    } else if (verb === undefined) {
      if (method === "GET") {
        const song = await call("song_read", { ...query, song_id: songId });
        // 좁혀 읽어도 검사는 곡 전체를 본다.
        return json({ song, check: checkSong(store.read(songId, query.version as number | undefined)) });
      }
      if (method === "DELETE") return json(await call("song_delete", { song_id: songId }));
    } else if (method === "GET") {
      if (verb === "check") return json(await call("song_check", { ...query, song_id: songId }));
      if (verb === "versions") return json(await call("song_versions", { song_id: songId }));
      if (verb === "midi") {
        const song = store.read(songId, query.version as number | undefined);
        const name = encodeURIComponent(`${song.title}.mid`);
        return reply(200, "audio/midi", writeMidi(song), { "Content-Disposition": `attachment; filename="${songId}.mid"; filename*=UTF-8''${name}` });
      }
    } else if (method === "POST") {
      // 주소의 id가 본문보다 앞선다.
      if (verb === "update") return json(await call("song_update", { ...(await readJson(req)), song_id: songId }));
      if (verb === "revert") return json(await call("song_revert", { ...(await readJson(req)), song_id: songId }));
      if (verb === "sections" && sectionId !== undefined) {
        return json(await call("section_write", { ...(await readJson(req)), song_id: songId, section_id: sectionId }));
      }
    }
    throw new HttpError(404, "없는 주소다");
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status =
        e instanceof HttpError ? e.status : e instanceof BadInput ? 400 : e instanceof NotFound ? 404 : e instanceof StaleVersion ? 409 : 500;
      if (status === 500) console.error(e);
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(
        JSON.stringify({
          error: status === 500 ? "처리하지 못했다" : (e as Error).message,
          ...(e instanceof StaleVersion ? { version: e.current } : {}),
        }),
      );
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
