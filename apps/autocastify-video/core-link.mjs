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
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// 모델을 부르는 것은 콘솔뿐이다 — 여기서 띄우는 프로그램에는 모델 키를 넘기지 않는다.
delete process.env.VIDEO_EDITOR_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

const PROTOCOL = 1;
const STATUS_WAIT_S = 25; // core.status가 일이 바뀔 때까지 기다리는 길이(하이브 상한)
const POLL_MS = 1000; // 기다리지 못하는 하이브는 도는 렌더를 모두 합쳐 1초에 한 번 읽는다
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
async function call(method, body, signal) {
  for (;;) {
    const res = await fetch(`${api}/v1/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (res.status === 429) {
      await sleep((Number(res.headers.get("retry-after")) || 2) * 1000, undefined, { signal });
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
    // 기본 읽기 단위(64KB)로는 수십 MB 영상의 해시가 세 배쯤 걸린다.
    createReadStream(path, { highWaterMark: 1 << 20 }).on("error", no).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex")));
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
const watching = new Map(); // 콘솔의 일 번호 → {done: 마지막으로 알린 done, stop: 기다리는 읽기를 끊는다}

function saveJobs() {
  mkdirSync(home, { recursive: true });
  writeFileSync(`${jobsFile}.tmp`, JSON.stringify(jobs));
  renameSync(`${jobsFile}.tmp`, jobsFile);
}

const resultDir = (hive) => join(data, "core-jobs", hive);

function unwatch(job) {
  watching.get(job)?.stop.abort();
  watching.delete(job);
}

function forget(job) {
  unwatch(job);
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
    watch(m.job);
  } catch (e) {
    failed(m.job, state.cancelled ? "CANCELLED" : "RENDER_FAILED", e.message);
  } finally {
    preparing.delete(m.job);
  }
}

async function cancelRender(job) {
  unwatch(job);
  try {
    await call("core.cancel", { job_id: jobs[job].hive });
  } catch (e) {
    if (e.status !== 404) log("취소하지 못했다:", e.message);
  }
  forget(job);
  failed(job, "CANCELLED", "취소됨");
}

/** 읽은 상태를 콘솔의 줄로 바꾼다. 일이 끝났으면 true. */
async function report(job, w, st) {
  const known = jobs[job];
  if (st.state === "done") {
    const video = st.files?.find((f) => f.endsWith(join("out", "video.mp4")));
    if (!video) {
      forget(job);
      failed(job, "RENDER_FAILED", "코어의 결과에 영상이 없다");
      return true;
    }
    const result = st.result ?? JSON.parse(readFileSync(join(resultDir(known.hive), "result.json"), "utf8"));
    const file = { sha256: await sha256(video), bytes: statSync(video).size, path: video };
    if (watching.get(job) !== w) return true; // 해시하는 사이에 취소됐다
    watching.delete(job); // 짝과 결과는 close까지 둔다
    say({ type: "done", job, files: [file], result });
    return true;
  }
  if (st.state === "failed" || st.state === "cancelled") {
    forget(job);
    if (st.state === "cancelled") failed(job, "CANCELLED", "취소됨");
    else failed(job, st.error_code || "RENDER_FAILED", st.error || "코어의 일이 실패했다");
    return true;
  }
  const done = Math.floor((st.progress ?? 0) * known.total);
  if (done !== w.done) {
    w.done = done;
    say({ type: "progress", job, done, total: known.total });
  }
  return false;
}

let paced = false; // 마지막 답에 rev가 없었다 — 기다리지 못하는 하이브
let lastTurn = 0;

/** 모든 렌더가 함께 서는 줄 — 1초에 하나씩 차례가 온다. */
function turn(signal) {
  lastTurn = Math.max(Date.now(), lastTurn) + POLL_MS;
  return sleep(lastTurn - Date.now(), undefined, { signal });
}

/** 렌더 하나를 끝까지 따라간다. 일이 바뀌면 답이 오고, 답이 오면 바로 다시 부른다. */
async function follow(job, w) {
  const { signal } = w.stop;
  let after; // 앞의 답의 rev. rev를 주지 않는 하이브에는 보내지 않는다 — 그 하이브는 after를 숫자로만 읽는다
  while (!signal.aborted) {
    try {
      if (paced) await turn(signal);
      const st = await call("core.status", { job_id: jobs[job].hive, after, wait: STATUS_WAIT_S }, signal);
      if (watching.get(job) !== w) return;
      paced = !st.rev;
      if (await report(job, w, st)) return;
      after = st.rev;
    } catch (e) {
      if (signal.aborted) return;
      if (e.status === 404) {
        forget(job);
        return failed(job, "JOB_UNKNOWN", "하이브가 모르는 일이다");
      }
      log("상태를 읽지 못했다:", e.message);
      after = undefined;
      await sleep(POLL_MS, undefined, { signal }).catch(() => {});
    }
  }
}

function watch(job) {
  unwatch(job);
  const w = { done: -1, stop: new AbortController() };
  watching.set(job, w);
  follow(job, w).catch((e) => log(e.message));
}

// ── 메인 코어(통로) ──

let channel; // 지금 열린 통로
let opening;
let hello; // 콘솔의 hello
let live; // 마지막으로 연 통로의 번호(약속) — 여는 중에 끝나도 닫을 수 있게 core.open을 부를 때부터 든다
let quitting = false;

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
  if (quitting) throw new Error("끝나는 중이다");
  const opened = call("core.open", { worker: main.id });
  live = opened.then((r) => r.channel_id, () => undefined);
  const res = await opened;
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

/** 열린 통로를 준다. 없으면 열고, 여는 중이면 그것을 기다린다. */
async function openedChannel() {
  if (channel) return channel;
  opening ??= openChannel()
    .then((ch) => {
      if (ch.over) throw new Error("코어가 끝났다");
      return (channel = ch);
    })
    .finally(() => (opening = undefined));
  return opening;
}

async function onChannel(m) {
  try {
    const ch = await openedChannel();
    ch.pending.set(m.job, true);
    await send(ch, m);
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
    say(ready);
    // 첫 미리보기에 여는 시간이 얹히지 않게 미리 연다. 못 열면 다음 일이 다시 연다.
    openedChannel().catch((e) => log("통로를 미리 열지 못했다:", e.message));
    return;
  }
  const known = jobs[m.job];
  if (m.type === "render") return startRender(m);
  if (m.type === "attach") {
    if (known) watch(m.job);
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
  [...watching.keys()].forEach(unwatch);
  quitting = true;
  if (channel) channel.over = true;
  const id = await live;
  // 404는 앞서 닫은 통로다.
  if (id) await call("core.close", { channel_id: id }).catch((e) => e.status === 404 || log("통로를 닫지 못했다:", e.message));
  process.exit(0); // 렌더는 코어 일이라 계속 돈다
}

rmSync(staging, { recursive: true, force: true }); // 앞선 프로세스가 보내다 만 것
try {
  jobs = JSON.parse(readFileSync(jobsFile, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") log("적어 둔 짝을 읽지 못했다:", e.message);
}
process.stdout.on("error", () => process.exit(0));
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    Promise.resolve()
      .then(() => onConsole(JSON.parse(line)))
      .catch((e) => log(e.message));
  })
  .on("close", quit);
