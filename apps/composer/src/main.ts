/**
 * 작곡 앱 — stdio MCP(앱 동작)와 화면 서버를 한 프로세스로 띄운다.
 * stdout은 MCP 전용이다. 사람이 볼 글은 stderr에 쓴다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, defineApp } from "@hive/app-sdk";
import { composerActions } from "./actions.js";
import { SongStore } from "./core/index.js";
import { startScreen } from "./http.js";

// 동작과 화면이 같은 저장소를 써야 AI가 고친 것이 화면에 바로 알려진다.
const store = new SongStore(join(dataDir(), "songs"));
const actions = composerActions(store);

const port = Number(process.env.HIVE_APP_PORT);
if (port) {
  // 묶음 안에서는 이 파일이 server.mjs이고 화면 파일은 옆의 ui/에 있다.
  await startScreen({ port, origin: process.env.HIVE_APP_ORIGIN, uiDir: fileURLToPath(new URL("./ui/", import.meta.url)), store, actions });
}

// 하이브가 stdin을 닫으면 화면 서버가 포트를 쥔 채 남지 않게 끝낸다.
process.stdin.on("end", () => process.exit(0));

await defineApp({ id: "composer", actions }).start();
