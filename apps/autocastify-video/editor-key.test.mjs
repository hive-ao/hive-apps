// 편집기 채팅의 모델 키 시험 — 묶음의 `hive-app.sh`를 가짜 앱 API·가짜 모델 서버 앞에서 띄운다.
// 돌리기: VIDEO_ENGINE=<video 실행 파일> node --test apps/autocastify-video/editor-key.test.mjs  (ffmpeg·curl 필요)
// VIDEO_BUNDLE=<묶음 폴더>를 주면 소스로 조립하지 않고 그 묶음을 띄운다.
// @author Seok Kyun. Choi.
// @since 2026-12-31
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const engine = process.env.VIDEO_ENGINE && resolve(process.env.VIDEO_ENGINE);
const here = dirname(fileURLToPath(import.meta.url));
const skip = engine ? false : "VIDEO_ENGINE이 없다";
const KEY = "sk-test-editor-key-0123456789";

let root, bundle, modelUrl;
const servers = [];
const modelCalls = [];

async function listen(handler) {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    await handler(req, res, body);
  });
  servers.push(server);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return `http://127.0.0.1:${server.address().port}`;
}

async function freePort() {
  const s = createServer();
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  const { port } = s.address();
  await new Promise((ok) => s.close(ok));
  return port;
}

async function until(what, f) {
  for (const t0 = Date.now(); Date.now() - t0 < 60_000; ) {
    const v = await f();
    if (v) return v;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`기다리다 끝났다: ${what}`);
}

const doc = () => ({
  version: 1,
  fps: 30,
  width: 320,
  height: 568,
  theme: { font: { display: join(root, "font.woff2") } },
  sources: { clip: { kind: "video", path: join(root, "clip.mp4") } },
  scenes: [
    {
      id: "s1",
      seconds: 2,
      background: { clip: { source: "clip", in: 0, speed: 1 } },
      elements: [{ id: "t", kind: "text", value: "열쇠", box: { x: 10, y: 200, w: 300, h: 120 }, style: { font: "display", size: 40, color: "#ffffff", align: "center" } }],
    },
  ],
});

/** 미리보기가 거치는 메인 코어의 통로를 이 PC의 `video core`로 흉내 낸다. */
function fakeCore(appData) {
  const work = mkdtempSync(join(root, "core-"));
  const lines = [];
  let proc;
  return {
    "core.open": () => {
      proc = spawn(engine, ["core"], { cwd: work, env: { PATH: process.env.PATH, HOME: work, VIDEO_FORCE_CPU: "1", VIDEO_CORE_WORK: join(work, "work") }, stdio: ["pipe", "pipe", "ignore"] });
      createInterface({ input: proc.stdout }).on("line", (line) => lines.push({ seq: lines.length + 1, line }));
      return { channel_id: "ch", worker: "m" };
    },
    "core.send": (b) => {
      b.lines.forEach((l) => proc.stdin.write(`${l}\n`));
      return { next: 0 };
    },
    "core.receive": async ({ after }) => {
      if (lines.length <= after) await new Promise((ok) => setTimeout(ok, 100));
      return { lines: lines.slice(after) };
    },
    "core.get": ({ paths }) => ({
      files: paths.map((file, i) => {
        const path = join(appData, `core-file-${lines.length}-${i}`);
        copyFileSync(file, path);
        return { file, path };
      }),
    }),
    "core.close": () => (proc?.kill(), {}),
    stop: () => proc?.kill(),
  };
}

/** 모든 파일의 내용에 키가 없는지 본다. */
function assertNoKeyIn(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) assertNoKeyIn(path);
    else if (e.isFile()) assert.ok(!readFileSync(path).includes(KEY), `키가 파일에 남았다: ${path}`);
  }
}

/** 이 프로세스의 자손 — 명령줄과 환경(리눅스만). */
function descendants(pid) {
  const out = [];
  for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="]).toString().split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  const family = new Set([pid]);
  for (let grown = true; grown; ) {
    grown = false;
    for (const p of out) if (family.has(p.ppid) && !family.has(p.pid)) (family.add(p.pid), (grown = true));
  }
  return out.filter((p) => family.has(p.pid));
}

/**
 * 앱을 띄우고 시험을 돌린 뒤 내린다. `keys`는 `keys.read`에 답하는 함수, 없으면(`null`) 하이브 밖이다.
 */
async function withApp(keys, env, run) {
  const appData = mkdtempSync(join(root, "data-"));
  const hiveLines = [];
  let api;
  const core = fakeCore(appData);
  if (keys) {
    api = await listen(async (req, res, body) => {
      hiveLines.push(`${req.url} ${body}`);
      if (req.url === "/v1/keys.read") {
        assert.equal(req.headers.authorization, "Bearer t");
        return keys(res, JSON.parse(body));
      }
      if (req.url === "/v1/workers.list") return res.end(JSON.stringify({ workers: [{ id: "m", name: "main", main: true, default: true }] }));
      const method = core[req.url.slice("/v1/".length)];
      if (!method) return res.writeHead(404).end();
      res.end(JSON.stringify(await method(JSON.parse(body))));
    });
  }
  const port = await freePort();
  const proc = spawn("bash", [join(bundle, "scripts", "hive-app.sh")], {
    env: {
      PATH: process.env.PATH,
      HOME: appData,
      VIDEO_FORCE_CPU: "1",
      VIDEO_ENGINE: engine,
      ANTHROPIC_BASE_URL: modelUrl,
      AUTOCAST_AI_URL: "http://127.0.0.1:1",
      HIVE_APP_PORT: String(port),
      HIVE_APP_DATA: appData,
      ...(api ? { HIVE_APP_API: api, HIVE_APP_TOKEN: "t" } : {}),
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout.on("data", (d) => (output += d));
  proc.stderr.on("data", (d) => (output += d));
  const exited = new Promise((ok) => proc.on("exit", ok));
  const rest = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/video/apis${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const answers = new Map();
  createInterface({ input: proc.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    answers.set(m.id, m);
  });
  const mcp = async (id, method, params) => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return until(`MCP ${method}`, () => answers.get(id));
  };
  try {
    await until("앱이 뜬다", async () => {
      assert.equal(proc.exitCode, null, output);
      return rest("GET", "/health").then((r) => r.status === 200, () => false);
    });
    await run({ rest, mcp, proc });
    assert.ok(!output.includes(KEY), "키가 표준 출력·오류에 있다");
    assert.ok(!hiveLines.join("\n").includes(KEY), "키가 앱 API로 나갔다");
    assertNoKeyIn(appData);
    return { output, hiveLines };
  } finally {
    proc.kill();
    core.stop();
    await exited;
  }
}

/** 미리보기와 MCP가 된다. */
async function works({ rest, mcp }) {
  const frame = await rest("POST", "/frames", { document: doc(), at: 1 });
  assert.equal(frame.status, 200, JSON.stringify(frame.body));
  const tools = await mcp(1, "tools/list", {});
  assert.ok(tools.result.tools.some((t) => t.name === "create_document"));
}

const say = (rest) => rest("POST", "/editor/threads/key-test/messages", { text: "새 영상을 만들어 줘" });

before(async () => {
  if (skip) return;
  root = mkdtempSync(join(tmpdir(), "editor-key-test-"));
  bundle = process.env.VIDEO_BUNDLE && resolve(process.env.VIDEO_BUNDLE);
  if (!bundle) {
    bundle = join(root, "bundle");
    mkdirSync(join(bundle, "scripts"), { recursive: true });
    mkdirSync(join(bundle, "bin"));
    for (const f of ["hive-app.sh", "core-link.mjs", "editor-key.mjs"]) copyFileSync(join(here, f), join(bundle, "scripts", f));
    symlinkSync(engine, join(bundle, "bin", "video"));
  }
  copyFileSync(process.env.VIDEO_FONT ?? join(dirname(engine), "..", "assets", "fonts", "NotoSansKR-ksx1001.woff2"), join(root, "font.woff2"));
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x568:rate=30:duration=4", "-pix_fmt", "yuv420p", join(root, "clip.mp4")]);
  // 첫 걸음은 문서를 만들라고 하고, 도구 결과를 받으면 끝낸다.
  modelUrl = await listen((req, res, body) => {
    const sent = JSON.parse(body);
    modelCalls.push({ url: req.url, key: req.headers["x-api-key"] });
    const done = JSON.stringify(sent.messages).includes('"tool_result"');
    res.end(JSON.stringify({ content: done ? [{ type: "text", text: '{"summary":"만들었다"}' }] : [{ type: "tool_use", id: "u1", name: "create_document", input: { name: "key-test", document: doc() } }] }));
  });
});

after(() => {
  if (skip) return;
  servers.forEach((s) => (s.closeAllConnections(), s.close()));
  rmSync(root, { recursive: true, force: true });
});

test("키가 있으면 편집기에서 보낸 말이 모델 서버에 닿고 새 판이 생긴다", { skip }, async () => {
  const keys = (res, { names }) => {
    assert.deepEqual(names, ["VIDEO_EDITOR_API_KEY"]);
    res.end(JSON.stringify({ values: { VIDEO_EDITOR_API_KEY: KEY }, missing: [], denied: [] }));
  };
  await withApp(keys, {}, async ({ rest, proc }) => {
    const sent = await say(rest);
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    const list = await until("AI가 끝낸다", async () => {
      const { body } = await rest("GET", "/editor/threads/key-test/messages");
      return !body.running && body;
    });
    assert.equal(list.version, 1, JSON.stringify(list));
    assert.deepEqual([...new Set(modelCalls.map((c) => `${c.url} ${c.key}`))], [`/v1/messages ${KEY}`]);

    await rest("POST", "/frames", { document: doc(), at: 1 }); // 연결 프로그램과 메인 코어를 띄운다
    const family = descendants(proc.pid);
    assert.ok(family.length >= 2, "연결 프로그램까지 떠 있다");
    assert.ok(!family.some((p) => p.args.includes(KEY)), "키가 명령줄에 있다");
  });
});

test("키가 있어도 연결 프로그램이 띄우는 프로그램에는 넘기지 않는다", { skip }, async () => {
  // 연결 프로그램이 판을 물으려 띄우는 엔진의 환경을 가로채 본다.
  const seen = join(root, "child-env");
  const spy = join(root, "spy-engine");
  writeFileSync(spy, `#!/bin/sh\nenv > "${seen}"\nexec "${engine}" "$@"\n`, { mode: 0o755 });
  const keys = (res) => res.end(JSON.stringify({ values: { VIDEO_EDITOR_API_KEY: KEY }, missing: [], denied: [] }));
  await withApp(keys, { VIDEO_ENGINE: spy, ANTHROPIC_API_KEY: KEY }, async ({ rest }) => {
    await rest("POST", "/frames", { document: doc(), at: 1 });
    await until("연결 프로그램이 엔진을 띄운다", () => existsSync(seen));
    const env = readFileSync(seen, "utf8");
    assert.match(env, /^HIVE_APP_API=/m);
    assert.ok(!env.includes(KEY), "연결 프로그램의 자식에 키가 있다");
    rmSync(seen);
  });
});

for (const [name, keys] of [
  ["키가 없으면", (res) => res.end(JSON.stringify({ values: {}, missing: ["VIDEO_EDITOR_API_KEY"], denied: [] }))],
  ["앱 API가 403이면", (res) => res.writeHead(403).end(`거절 ${KEY}`)],
  ["앱 API가 500이면", (res) => res.writeHead(500).end(`오류 ${KEY}`)],
  ["앱 API의 답이 JSON이 아니면", (res) => res.end(KEY)],
  ["앱 API가 답하지 않으면", () => {}],
]) {
  test(`${name} 앱이 뜨고 미리보기와 MCP가 된다`, { skip }, async () => {
    const before = modelCalls.length;
    await withApp(keys, {}, async (app) => {
      await works(app);
      const sent = await say(app.rest);
      // 키가 없으면 본체는 AI 앱(여기서는 닫힌 포트)을 부른다 — 모델 서버에는 닿지 않는다.
      if (sent.status === 202) await until("AI가 끝낸다", async () => !(await app.rest("GET", "/editor/threads/key-test/messages")).body.running);
    });
    assert.equal(modelCalls.length, before);
  });
}

test("하이브 밖에서는 키를 읽지 않고 전과 같이 뜬다", { skip }, async () => {
  const { output } = await withApp(null, {}, works);
  assert.ok(!output.includes("editor-key"), output);
});

// 아래 시험은 엔진 없이 돈다 — 엔진 자리에 받은 환경 값을 찍는 가짜를 둔다.
test("키가 없을 때의 할 일 글은 하이브 앱으로 뜰 때만 준다", () => {
  const dir = mkdtempSync(join(tmpdir(), "editor-key-help-"));
  try {
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "bin"));
    for (const f of ["hive-app.sh", "core-link.mjs", "editor-key.mjs"]) copyFileSync(join(here, f), join(dir, "scripts", f));
    writeFileSync(join(dir, "bin", "video"), "#!/bin/sh\nenv\n", { mode: 0o755 });
    const run = (env) => execFileSync("bash", [join(dir, "scripts", "hive-app.sh")], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "ignore"] }).toString();
    const help = /^VIDEO_EDITOR_KEY_HELP=(.*)$/m;

    assert.equal(run({ HIVE_APP_API: "http://127.0.0.1:1", HIVE_APP_TOKEN: "t" }).match(help)?.[1], "설정 › 하이브 › 키에서 영상 편집기 앱 범위에 VIDEO_EDITOR_API_KEY를 넣고 앱을 다시 시작한다");
    assert.doesNotMatch(run({}), help);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
