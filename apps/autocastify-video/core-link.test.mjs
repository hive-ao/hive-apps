// 연결 프로그램 시험 — 가짜 앱 API 뒤에 실제 `video core`를 두고, 실제 콘솔(`video serve`)에서 끝까지 돌린다.
// 돌리기: VIDEO_ENGINE=<video 실행 파일> node --test apps/autocastify-video/core-link.test.mjs  (ffmpeg 필요)
// @author Seok Kyun. Choi.
// @since 2026-12-31
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const engine = process.env.VIDEO_ENGINE && resolve(process.env.VIDEO_ENGINE);
const here = dirname(fileURLToPath(import.meta.url));
const skip = engine ? false : "VIDEO_ENGINE이 없다";

/** 앱 API의 코어 메서드를 이 PC의 프로세스로 흉내 낸다. 서브 워커의 파일은 `remote` 폴더에 둔다. */
function fakeHive(root, appData) {
  const remote = join(root, "remote");
  const channels = new Map();
  const jobs = new Map();
  const calls = [];
  const env = (mode, work) => ({ PATH: process.env.PATH, HOME: work, HIVE_CORE_MODE: mode, VIDEO_FORCE_CPU: "1", VIDEO_CORE_WORK: join(work, "work") });
  let n = 0;
  const opts = { old: false }; // old: rev도 기다리기도 없는 하이브
  const waiting = new Set(); // 지금 기다리는 core.status
  const statusCalls = []; // {job_id, after, wait, at}
  const changed = (job) => job.wake.splice(0).forEach((w) => w());
  const revOf = (job) => `${job.state}:${job.progress}`;

  const methods = {
    "workers.list": () => ({ workers: [{ id: "m", name: "main", main: true, default: true }, { id: "s", name: "sub", main: false }] }),
    "core.open": ({ worker }) => {
      assert.equal(worker, "m", "통로는 늘 메인");
      const id = `ch${++n}`;
      const work = join(root, id);
      mkdirSync(work, { recursive: true });
      const proc = spawn(engine, ["core"], { cwd: work, env: env("channel", work), stdio: ["pipe", "pipe", "inherit"] });
      const ch = { proc, work, lines: [], seq: 0, wake: [] };
      createInterface({ input: proc.stdout }).on("line", (line) => {
        ch.lines.push({ seq: ++ch.seq, line });
        ch.wake.splice(0).forEach((w) => w());
      });
      channels.set(id, ch);
      return { channel_id: id, worker };
    },
    "core.send": ({ channel_id, lines }) => {
      lines.forEach((l) => channels.get(channel_id).proc.stdin.write(`${l}\n`));
      return { next: 0 };
    },
    "core.receive": async ({ channel_id, after }) => {
      const ch = channels.get(channel_id);
      if (!ch) return { lines: [], closed: true, reason: "닫혔다" };
      if (!ch.lines.some((l) => l.seq > after)) await new Promise((ok) => (ch.wake.push(ok), setTimeout(ok, 500)));
      return { lines: ch.lines.filter((l) => l.seq > after) };
    },
    "core.close": ({ channel_id }) => {
      channels.get(channel_id)?.proc.kill();
      channels.delete(channel_id);
      return {};
    },
    "core.get": ({ channel_id, paths }) => {
      const out = join(appData, "core-files", channel_id);
      mkdirSync(out, { recursive: true });
      return {
        files: paths.map((p, i) => {
          assert.ok(p.startsWith(channels.get(channel_id).work), "일 폴더 밖");
          const path = join(out, `${++n}-${i}`);
          copyFileSync(p, path);
          return { file: p, path };
        }),
      };
    },
    "core.put": ({ worker, files }) => {
      mkdirSync(remote, { recursive: true });
      return {
        worker,
        files: files.map((file) => {
          assert.ok(file.startsWith(appData), `앱 데이터 밖: ${file}`);
          const path = join(remote, createHash("sha256").update(readFileSync(file)).digest("hex"));
          copyFileSync(file, path);
          return { file, path };
        }),
      };
    },
    "core.start": ({ worker, input }) => {
      assert.ok(!("target" in input), "target은 input에서 뺀다");
      if (!["m", "s"].includes(worker)) throw new Error(`그런 워커가 없다: ${worker}`);
      const id = `job${++n}`;
      const work = join(root, id);
      mkdirSync(work, { recursive: true });
      writeFileSync(join(work, "input.json"), JSON.stringify(input));
      const proc = spawn(engine, ["core", "--job", work], { cwd: work, env: env("job", work), stdio: ["ignore", "pipe", "inherit"], detached: true });
      const job = { proc, work, worker, input, state: "running", progress: 0, wake: [] };
      createInterface({ input: proc.stdout }).on("line", (l) => {
        job.progress = JSON.parse(l).progress;
        changed(job);
      });
      proc.on("close", (code) => {
        if (job.state !== "running") return;
        const dir = join(appData, "core-jobs", id);
        mkdirSync(join(dir, "out"), { recursive: true });
        copyFileSync(join(work, "result.json"), join(dir, "result.json"));
        job.files = [join(dir, "result.json")];
        if (code === 0) {
          copyFileSync(join(work, "out", "video.mp4"), join(dir, "out", "video.mp4"));
          job.files.push(join(dir, "out", "video.mp4"));
          job.result = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
        } else {
          const { error } = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
          job.error = error.message;
          job.error_code = error.code;
        }
        job.state = code === 0 ? "done" : "failed";
        changed(job);
      });
      jobs.set(id, job);
      return { job_id: id, worker };
    },
    "core.status": async ({ job_id, after, wait }, res) => {
      statusCalls.push({ job_id, after, wait, at: Date.now() });
      const job = jobs.get(job_id);
      // 옛 하이브는 after를 core.receive의 줄 번호(숫자)로만 읽는다.
      if (opts.old) assert.equal(after, undefined, "rev를 주지 않았는데 after를 보냈다");
      else if (wait && after === revOf(job)) {
        await new Promise((ok) => {
          const end = () => {
            clearTimeout(timer);
            waiting.delete(end);
            ok();
          };
          const timer = setTimeout(end, wait * 1000);
          waiting.add(end);
          job.wake.push(end);
          res.on("close", end);
        });
      }
      const { proc, work, input, wake, ...st } = job;
      return { job_id, ...st, ...(!opts.old && { rev: revOf(job) }) };
    },
    "core.cancel": ({ job_id }) => {
      const job = jobs.get(job_id);
      job.state = "cancelled";
      changed(job);
      process.kill(-job.proc.pid, "SIGKILL");
      return {};
    },
  };

  const server = createServer(async (req, res) => {
    const method = req.url.replace("/v1/", "");
    let body = "";
    for await (const c of req) body += c;
    calls.push(method);
    try {
      res.end(JSON.stringify(await methods[method](JSON.parse(body), res)));
    } catch (e) {
      res.writeHead(400).end(String(e.message));
    }
  });
  return {
    jobs,
    calls,
    opts,
    waiting,
    statusCalls,
    listen: () => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${server.address().port}`))),
    close: () => {
      channels.forEach((c) => c.proc.kill());
      jobs.forEach((j) => j.state === "running" && process.kill(-j.proc.pid, "SIGKILL"));
      server.close();
    },
  };
}

let root, appData, base, hive, url, console_;
const font = () => join(root, "font.woff2");

async function startConsole() {
  const proc = spawn(engine, ["serve", "--port", "0", "--no-mcp", "--base", base, "--data", join(appData, "video-engine")], {
    cwd: base,
    env: {
      ...process.env,
      VIDEO_FORCE_CPU: "1",
      VIDEO_CORE_COMMAND: JSON.stringify([process.execPath, join(here, "core-link.mjs")]),
      VIDEO_ENGINE: engine,
      HIVE_APP_API: url,
      HIVE_APP_TOKEN: "t",
      HIVE_APP_DATA: appData,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const port = await new Promise((ok, no) => {
    createInterface({ input: proc.stderr }).on("line", (l) => {
      const m = l.match(/^REST http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) ok(m[1]);
      else console.error(l);
    });
    proc.on("exit", () => no(new Error("콘솔이 뜨지 않았다")));
  });
  const api = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/video/apis${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { proc, api };
}

async function until(what, f) {
  for (const t0 = Date.now(); Date.now() - t0 < 90_000; ) {
    const v = await f();
    if (v) return v;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`기다리다 끝났다: ${what}`);
}

const doc = (clip, seconds) => ({
  version: 1,
  fps: 30,
  width: 320,
  height: 568,
  theme: { font: { display: font() } },
  sources: { clip: { kind: "video", path: clip } },
  scenes: [
    {
      id: "s1",
      seconds,
      background: { clip: { source: "clip", in: 0, speed: Math.min(1, 3.5 / seconds) } },
      elements: [{ id: "t", kind: "text", value: "연결", box: { x: 10, y: 200, w: 300, h: 120 }, style: { font: "display", size: 40, color: "#ffffff", align: "center" } }],
    },
  ],
});

async function render(body) {
  const sent = await console_.api("POST", "/renders", body);
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  return sent.body.id;
}
const job = async (id) => (await console_.api("GET", `/renders/${id}`)).body;
const finished = (id) => until("렌더 끝", async () => [await job(id)].find((j) => ["COMPLETED", "FAILED", "CANCELLED"].includes(j.status)));
const staging = () => (existsSync(join(appData, "core-link", "staging")) ? readdirSync(join(appData, "core-link", "staging")) : []);

before(async () => {
  if (skip) return;
  root = mkdtempSync(join(tmpdir(), "core-link-test-"));
  appData = join(root, "app-data");
  base = join(root, "outside"); // 앱 데이터 밖의 소재
  mkdirSync(appData, { recursive: true });
  mkdirSync(base);
  copyFileSync(process.env.VIDEO_FONT ?? join(dirname(engine), "..", "assets", "fonts", "NotoSansKR-ksx1001.woff2"), font());
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x568:rate=30:duration=4", "-pix_fmt", "yuv420p", join(base, "clip.mp4")]);
  hive = fakeHive(root, appData);
  url = await hive.listen();
  console_ = await startConsole();
});

after(() => {
  if (skip) return;
  console_.proc.kill();
  hive.close();
  rmSync(root, { recursive: true, force: true });
});

test("미리보기·박자·구간은 메인 통로로 간다", { skip }, async () => {
  const frame = await console_.api("POST", "/frames", { document: doc("clip.mp4", 2), at: 1 });
  assert.equal(frame.status, 200, JSON.stringify(frame.body));
  assert.ok(existsSync(frame.body.png));
  const scout = await console_.api("POST", "/trailers/scout", { source: "clip.mp4", length: 1, sheet: true });
  assert.equal(scout.status, 200, JSON.stringify(scout.body));
  assert.equal(hive.calls.filter((c) => c === "core.open").length, 1, "통로 하나를 이어 쓴다");
  assert.ok(!hive.calls.includes("core.put"), "메인은 파일을 옮기지 않는다");
});

test("메인 렌더는 옮기지 않고, 서브 워커 렌더는 앱 데이터 밖 소재를 복제해 보낸다", { skip }, async () => {
  const main = await finished(await render({ document: doc("clip.mp4", 2) }));
  assert.equal(main.status, "COMPLETED", JSON.stringify(main));
  assert.ok(!hive.calls.includes("core.put"));
  const sub = await finished(await render({ document: doc("clip.mp4", 2), target: "sub" }));
  assert.equal(sub.status, "COMPLETED", JSON.stringify(sub));
  assert.ok(hive.calls.includes("core.put"));
  assert.equal([...hive.jobs.values()].at(-1).worker, "s");
  assert.deepEqual(staging(), []);
  await until("close 뒤 정리", () => readdirSync(join(appData, "core-jobs")).length === 0);
  assert.equal(readFileSync(join(appData, "core-link", "jobs.json"), "utf8"), "{}");
});

test("취소하면 코어 일을 내린다", { skip }, async () => {
  const id = await render({ document: doc("clip.mp4", 120) });
  await until("진행", async () => (await job(id)).progress > 0);
  assert.equal((await console_.api("DELETE", `/renders/${id}`)).status, 200);
  await until("코어 취소", () => [...hive.jobs.values()].at(-1).state === "cancelled");
  assert.equal((await finished(id)).status, "CANCELLED");
});

test("콘솔을 다시 띄워도 렌더를 이어 받는다", { skip }, async () => {
  const id = await render({ document: doc("clip.mp4", 40) });
  await until("진행", async () => (await job(id)).progress > 0);
  const exited = new Promise((ok) => console_.proc.on("exit", ok));
  console_.proc.kill("SIGKILL");
  await exited;
  console_ = await startConsole();
  const done = await finished(id);
  assert.equal(done.status, "COMPLETED", JSON.stringify(done));
  assert.equal(done.frames, 1200);
});

test("렌더마다 바뀔 때까지 기다려 읽는다", { skip }, async () => {
  const from = hive.statusCalls.length;
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await render({ document: doc("clip.mp4", 10) }));
  for (const id of ids) assert.equal((await finished(id)).status, "COMPLETED");
  const calls = hive.statusCalls.slice(from);
  assert.ok(calls.every((c) => c.wait === 25));
  // 일마다 첫 호출만 after 없이 바로 묻고, 그 뒤는 앞의 답의 rev를 싣는다.
  assert.equal(calls.filter((c) => c.after === undefined).length, 3);
  assert.equal(new Set(calls.map((c) => `${c.job_id} ${c.after}`)).size, calls.length, "같은 상태를 두 번 묻지 않는다");
});

test("취소하면 기다리던 읽기를 끊는다", { skip }, async () => {
  const id = await render({ document: doc("clip.mp4", 120) });
  await until("진행", async () => (await job(id)).progress > 0);
  const [hiveId, core] = [...hive.jobs].at(-1);
  process.kill(-core.proc.pid, "SIGSTOP"); // 바뀌는 것이 없어 읽기가 기다린다
  await until("기다림", () => hive.waiting.size === 1);
  const from = hive.statusCalls.length;
  assert.equal((await console_.api("DELETE", `/renders/${id}`)).status, 200);
  await until("끊김", () => hive.waiting.size === 0);
  assert.equal((await finished(id)).status, "CANCELLED");
  assert.equal(hive.statusCalls.slice(from).filter((c) => c.job_id === hiveId).length, 0);
});

test("rev가 없는 하이브에서는 모든 렌더를 합쳐 1초에 한 번 읽는다", { skip }, async (t) => {
  hive.opts.old = true;
  t.after(() => (hive.opts.old = false));
  const from = hive.statusCalls.length;
  const ids = [await render({ document: doc("clip.mp4", 20) }), await render({ document: doc("clip.mp4", 20) })];
  for (const id of ids) assert.equal((await finished(id)).status, "COMPLETED");
  const at = hive.statusCalls.slice(from).map((c) => c.at);
  assert.ok(at.length >= 3, `읽은 수 ${at.length}`);
  // 일마다의 첫 읽기 둘 뒤로는 1초에 하나다.
  at.slice(2).reduce((prev, now) => (assert.ok(now - prev > 900, `${now - prev}ms 만에 다시 읽었다`), now));
});

test("코어가 실패하면 그 까닭이 렌더에 남는다", { skip }, async () => {
  const done = await finished(await render({ document: doc("clip.mp4", 2), target: "no-such-worker" }));
  assert.equal(done.status, "FAILED", JSON.stringify(done));
  assert.match(done.error, /그런 워커가 없다/);
});

test("core.sh는 일로 뜰 때만 HIVE_CORE_DATA 아래에 GPU 확인 파일을 준다", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-sh-test-"));
  mkdirSync(join(dir, "bin"));
  copyFileSync(join(here, "core.sh"), join(dir, "core.sh"));
  writeFileSync(join(dir, "bin", "video"), '#!/bin/sh\nprintf %s "${VIDEO_DEVICE_FILE-none}"\n', { mode: 0o755 });
  const run = (env) => execFileSync("bash", [join(dir, "core.sh")], { cwd: dir, env: { PATH: process.env.PATH, ...env }, stdio: "pipe" }).toString();
  assert.equal(run({ HIVE_CORE_MODE: "job", HIVE_CORE_DATA: join(dir, "data") }), join(dir, "data", "video-device"));
  assert.equal(run({ HIVE_CORE_MODE: "job" }), "none");
  assert.equal(run({ HIVE_CORE_MODE: "channel", HIVE_CORE_DATA: join(dir, "data") }), "none");
  rmSync(dir, { recursive: true, force: true });
});

test("core.sh는 엔진이 안 뜨면 까닭을 사람 말로 낸다", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-sh-test-"));
  mkdirSync(join(dir, "bin"));
  copyFileSync(join(here, "core.sh"), join(dir, "core.sh"));
  writeFileSync(join(dir, "bin", "video"), '#!/bin/sh\necho "version \\`GLIBC_2.99\' not found \\"x\\"" >&2\nexit 1\n', { mode: 0o755 });
  const run = (args, mode) => {
    try {
      execFileSync("bash", [join(dir, "core.sh"), ...args], { cwd: dir, env: { PATH: process.env.PATH, HIVE_CORE_MODE: mode }, stdio: "pipe" });
    } catch (e) {
      return e.stdout.toString();
    }
    throw new Error("성공했다");
  };
  assert.match(run(["--check"], ""), /glibc가 엔진이 필요한 판보다 낮다/);
  assert.equal(JSON.parse(run([], "channel")).type, "unavailable");
  run([], "job");
  assert.equal(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).error.code, "CORE_UNAVAILABLE");
  rmSync(dir, { recursive: true, force: true });
});
