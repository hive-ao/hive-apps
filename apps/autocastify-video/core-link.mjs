#!/usr/bin/env node
// 연결 프로그램 — 콘솔(`bin/video mcp`)의 코어 줄을 하이브 앱 API로 잇는다. 설계: docs/design-video.md.
// 미리보기·박자·구간·검사는 메인 코어의 통로, 렌더는 고른 워커의 코어 일이다.
// @author Seok Kyun. Choi.
// @since 2026-12-31
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants, createReadStream, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// 모델을 부르는 것은 콘솔뿐이다 — 여기서 띄우는 프로그램에는 모델 키를 넘기지 않는다.
delete process.env.VIDEO_EDITOR_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

const PROTOCOL = 1;
const POLL_MS = 1000; // core.status는 도는 렌더를 모두 합쳐 1초에 한 번
const HANDSHAKE_MS = 30_000;
const PUT_BATCH = 100;

const api = process.env.HIVE_APP_API?.replace(/\/$/, "");
const token = process.env.HIVE_APP_TOKEN;
const data = process.env.HIVE_APP_DATA;
if (!api || !token || !data) {
  console.error("core-link: HIVE_APP_API·HIVE_APP_TOKEN·HIVE_APP_DATA가 있어야 한다");
  process.exit(2);
}
const home = join(data, "core-link");
const staging = join(home, "staging");
const jobsFile = join(home, "jobs.json");
const engine = process.env.VIDEO_ENGINE ?? join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "video");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const failed = (job, code, message) => say({ type: "failed", job, code, message });
const log = (...a) => console.error("core-link:", ...a);

// ── 앱 API ──

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 상한(429)은 하이브가 말한 만큼 기다렸다 다시 부른다. */
async function call(method, body) {
  for (;;) {
    const res = await fetch(`${api}/v1/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 429) {
      await sleep((Number(res.headers.get("retry-after")) || 2) * 1000);
      continue;
    }
    const text = await res.text();
    if (res.status === 413) throw new ApiError(413, `하이브 앱 API(${method})의 본문 상한을 넘었다 — 문서가 너무 크다`);
    if (!res.ok) throw new ApiError(res.status, text.trim() || `${method}: HTTP ${res.status}`);
    return JSON.parse(text);
  }
}

// ── 파일 ──

function sha256(path) {
  return new Promise((ok, no) => {
    const h = createHash("sha256");
    createReadStream(path).on("error", no).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex")));
  });
}

function insideData(path) {
  const rel = relative(realpathSync(data), realpathSync(path));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`);
}

const staged = new Map(); // 복제 경로 → 쓰는 수

/** core.put은 앱 데이터 안의 파일만 받는다 — 밖의 소재는 복제해 보내고 `release`로 지운다. */
async function sendable(file) {
  if (insideData(file.path)) return { name: resolve(file.path), release: () => {} };
  mkdirSync(staging, { recursive: true });
  const name = join(staging, file.sha256);
  const entry = staged.get(name) ?? { users: 0 };
  staged.set(name, entry);
  entry.users += 1;
  const release = () => {
    if (--entry.users > 0) return;
    staged.delete(name);
    rmSync(name, { force: true });
  };
  try {
    entry.copy ??= copyFile(file.path, `${name}.part`, constants.COPYFILE_FICLONE).then(() => renameSync(`${name}.part`, name));
    await entry.copy;
  } catch (e) {
    rmSync(`${name}.part`, { force: true });
    release();
    throw e;
  }
  return { name, release };
}

/** 파일을 워커에 두고 `path`를 그 워커의 경로로 바꾼 목록과 워커를 돌려준다. */
async function put(worker, files) {
  const out = [];
  let chosen = worker;
  for (let i = 0; i < files.length; i += PUT_BATCH) {
    const batch = files.slice(i, i + PUT_BATCH);
    const sent = [];
    try {
      for (const f of batch) sent.push(await sendable(f));
      const res = await call("core.put", { worker: chosen, files: sent.map((s) => s.name) });
      chosen = res.worker;
      res.files.forEach((r, n) => out.push({ ...batch[n], path: r.path }));
    } finally {
      sent.forEach((s) => s.release());
    }
  }
  return { worker: chosen, files: out };
}

async function workers() {
  return (await call("workers.list", {})).workers;
}

// ── 렌더(코어 일) ──

/** 콘솔의 일 번호 → {hive, total, worker}. 콘솔이 다시 떠도 이어 받도록 파일에 남긴다. */
let jobs = {};
const preparing = new Map(); // 콘솔의 일 번호 → {cancelled}
const watching = new Map(); // 콘솔의 일 번호 → 마지막으로 알린 done

function saveJobs() {
  mkdirSync(home, { recursive: true });
  writeFileSync(`${jobsFile}.tmp`, JSON.stringify(jobs));
  renameSync(`${jobsFile}.tmp`, jobsFile);
}

const resultDir = (hive) => join(data, "core-jobs", hive);

function forget(job) {
  watching.delete(job);
  const known = jobs[job];
  if (!known) return;
  rmSync(resultDir(known.hive), { recursive: true, force: true });
  delete jobs[job];
  saveJobs();
}

/** 엔진의 total_frames와 같은 셈. */
function totalFrames(doc) {
  return doc.scenes.reduce((n, s) => n + Math.max(1, Math.round((s.seconds ?? 0) * doc.fps)), 0);
}

async function startRender(m) {
  const state = { cancelled: false };
  preparing.set(m.job, state);
  try {
    const { target, ...input } = m;
    const list = await workers();
    const picked = target ? list.find((w) => w.id === target || w.name === target) : (list.find((w) => w.default) ?? list.find((w) => w.main));
    let worker = picked?.id ?? target;
    // 메인은 옮기지 않는다 — 콘솔이 적은 경로를 코어가 그대로 연다. 모르는 워커는 하이브가 까닭을 말하게 둔다.
    let files;
    if (picked && !picked.main) {
      const sent = await put(worker, input.files);
      worker = sent.worker;
      input.files = sent.files;
      files = sent.files.map((f) => f.path);
    }
    if (state.cancelled) return failed(m.job, "CANCELLED", "취소됨");
    const res = await call("core.start", { worker, input, files });
    jobs[m.job] = { hive: res.job_id, total: totalFrames(input.doc), worker: res.worker };
    saveJobs();
    if (state.cancelled) return await cancelRender(m.job);
    watching.set(m.job, -1);
  } catch (e) {
    failed(m.job, state.cancelled ? "CANCELLED" : "RENDER_FAILED", e.message);
  } finally {
    preparing.delete(m.job);
  }
}

async function cancelRender(job) {
  watching.delete(job);
  try {
    await call("core.cancel", { job_id: jobs[job].hive });
  } catch (e) {
    if (e.status !== 404) log("취소하지 못했다:", e.message);
  }
  forget(job);
  failed(job, "CANCELLED", "취소됨");
}

async function check(job) {
  const known = jobs[job];
  let st;
  try {
    st = await call("core.status", { job_id: known.hive });
  } catch (e) {
    if (e.status !== 404 || !watching.has(job)) return log("상태를 읽지 못했다:", e.message);
    forget(job);
    return failed(job, "JOB_UNKNOWN", "하이브가 모르는 일이다");
  }
  if (!watching.has(job)) return; // 기다리는 사이에 취소됐다
  if (st.state === "done") {
    const video = st.files?.find((f) => f.endsWith(join("out", "video.mp4")));
    if (!video) {
      forget(job);
      return failed(job, "RENDER_FAILED", "코어의 결과에 영상이 없다");
    }
    const result = st.result ?? JSON.parse(readFileSync(join(resultDir(known.hive), "result.json"), "utf8"));
    const file = { sha256: await sha256(video), bytes: statSync(video).size, path: video };
    watching.delete(job); // 짝과 결과는 close까지 둔다
    return say({ type: "done", job, files: [file], result });
  }
  if (st.state === "failed" || st.state === "cancelled") {
    forget(job);
    if (st.state === "cancelled") return failed(job, "CANCELLED", "취소됨");
    return failed(job, st.error_code || "RENDER_FAILED", st.error || "코어의 일이 실패했다");
  }
  const done = Math.floor((st.progress ?? 0) * known.total);
  if (done !== watching.get(job)) {
    watching.set(job, done);
    say({ type: "progress", job, done, total: known.total });
  }
}

async function poll() {
  let turn = 0;
  for (;;) {
    await sleep(POLL_MS);
    const ids = [...watching.keys()];
    if (ids.length) await check(ids[turn++ % ids.length]).catch((e) => log(e.message));
  }
}

// ── 메인 코어(통로) ──

let channel; // 지금 열린 통로
let opening;
let hello; // 콘솔의 hello

function closeChannel(ch, reason) {
  if (ch.over) return;
  ch.over = true;
  if (channel === ch) channel = undefined;
  ch.ready.no(new Error(reason));
  for (const job of ch.pending.keys()) failed(job, "CORE_EXITED", reason);
  ch.pending.clear();
  call("core.close", { channel_id: ch.id }).catch((e) => log("통로를 닫지 못했다:", e.message));
}

/** 번호를 매겨 차례로 보낸다. 답을 못 받으면 같은 번호로 다시 부른다. */
function send(ch, message) {
  const seq = ch.seq++;
  const line = JSON.stringify(message);
  ch.sending = ch.sending.then(async () => {
    for (let attempt = 1; !ch.over; attempt++) {
      try {
        const res = await call("core.send", { channel_id: ch.id, seq, lines: [line] });
        if (res.closed) closeChannel(ch, res.reason || "코어가 끝났다");
        return;
      } catch (e) {
        if (attempt >= 3 || (e.status && e.status < 500 && e.status !== 409)) return closeChannel(ch, e.message);
        await sleep(attempt * 1000);
      }
    }
  });
  return ch.sending;
}

/** 코어가 작업 폴더에 쓴 파일을 앱 데이터로 가져와 경로를 바꿔 콘솔에 넘긴다. */
async function deliver(ch, m) {
  if (m.type === "done" && m.files?.length) {
    const got = await call("core.get", { channel_id: ch.id, paths: m.files.map((f) => f.path) });
    m.files = m.files.map((f, i) => ({ ...f, path: got.files[i].path }));
    ch.fetched.set(m.job, m.files.map((f) => f.path));
  }
  if (m.type !== "progress") ch.pending.delete(m.job);
  say(m);
}

function onLine(ch, line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return closeChannel(ch, `코어가 줄 약속이 아닌 글을 냈다: ${line.slice(0, 200)}`);
  }
  if (m.type === "unavailable") return closeChannel(ch, m.message); // core.sh가 엔진을 못 띄운 까닭
  if (m.type === "ready") {
    if (m.protocol === hello.protocol && m.version === hello.version) return ch.ready.ok();
    return closeChannel(ch, `코어의 판이 다르다(콘솔 ${hello.version}, 코어 ${m.version})`);
  }
  ch.delivering = ch.delivering.then(() =>
    deliver(ch, m).catch((e) => {
      ch.pending.delete(m.job);
      failed(m.job, "CORE_RESULT_INVALID", e.message);
    }),
  );
}

async function receive(ch) {
  let after = 0;
  let errors = 0;
  while (!ch.over) {
    try {
      const res = await call("core.receive", { channel_id: ch.id, after, wait: 25 });
      errors = 0;
      for (const l of res.lines) {
        after = l.seq;
        onLine(ch, l.line);
      }
      if (res.closed) {
        await ch.delivering;
        return closeChannel(ch, res.reason || "코어가 끝났다");
      }
    } catch (e) {
      if (ch.over) return;
      if (e.status === 404 || ++errors >= 5) return closeChannel(ch, e.message);
      await sleep(errors * 1000);
    }
  }
}

async function openChannel() {
  const main = (await workers()).find((w) => w.main);
  if (!main) throw new Error("메인 워커를 찾지 못했다");
  const res = await call("core.open", { worker: main.id });
  const ch = { id: res.channel_id, seq: 1, sending: Promise.resolve(), delivering: Promise.resolve(), pending: new Map(), fetched: new Map(), over: false };
  const greeted = new Promise((ok, no) => (ch.ready = { ok, no }));
  const timer = setTimeout(() => closeChannel(ch, "코어가 ready를 보내지 않았다"), HANDSHAKE_MS);
  receive(ch);
  send(ch, hello);
  try {
    await greeted;
  } finally {
    clearTimeout(timer);
  }
  return ch;
}

async function onChannel(m) {
  try {
    if (!channel) {
      opening ??= openChannel().finally(() => (opening = undefined));
      channel = await opening;
    }
    channel.pending.set(m.job, true);
    await send(channel, m);
  } catch (e) {
    failed(m.job, "CORE_START_FAILED", e.message);
  }
}

// ── 콘솔의 줄 ──

/** 함께 묶인 엔진의 판 — 코어 줄로 직접 묻는다. */
function engineVersion() {
  const out = execFileSync(engine, ["core"], {
    input: `${JSON.stringify({ type: "hello", protocol: PROTOCOL, version: "" })}\n`,
    env: { ...process.env, VIDEO_CORE_WORK: join(home, "hello") },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: HANDSHAKE_MS,
  });
  return JSON.parse(out.toString().split("\n")[0]);
}

function onConsole(m) {
  if (m.type === "hello") {
    const ready = engineVersion();
    hello = { type: "hello", protocol: ready.protocol, version: ready.version };
    return say(ready);
  }
  const known = jobs[m.job];
  if (m.type === "render") return startRender(m);
  if (m.type === "attach") {
    if (known) watching.set(m.job, -1);
    else failed(m.job, "JOB_UNKNOWN", "이어 받을 일이 없다");
    return;
  }
  if (m.type === "cancel") {
    if (preparing.has(m.job)) preparing.get(m.job).cancelled = true;
    else if (known) return cancelRender(m.job);
    else if (channel?.pending.has(m.job)) return send(channel, m);
    return;
  }
  if (m.type === "close") {
    if (known) return forget(m.job);
    if (!channel) return;
    for (const path of channel.fetched.get(m.job) ?? []) rmSync(path, { force: true });
    channel.fetched.delete(m.job);
    return send(channel, m);
  }
  if (["frame", "beats", "scout", "inspect"].includes(m.type)) return onChannel(m);
  failed(m.job, "UNKNOWN_TYPE", `모르는 일이다: ${m.type}`);
}

async function quit() {
  const ch = channel;
  if (ch) {
    ch.over = true;
    await call("core.close", { channel_id: ch.id }).catch((e) => log("통로를 닫지 못했다:", e.message));
  }
  process.exit(0); // 렌더는 코어 일이라 계속 돈다
}

rmSync(staging, { recursive: true, force: true }); // 앞선 프로세스가 보내다 만 것
try {
  jobs = JSON.parse(readFileSync(jobsFile, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") log("적어 둔 짝을 읽지 못했다:", e.message);
}
process.stdout.on("error", () => process.exit(0));
poll();
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    Promise.resolve()
      .then(() => onConsole(JSON.parse(line)))
      .catch((e) => log(e.message));
  })
  .on("close", quit);
