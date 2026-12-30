#!/usr/bin/env node
/**
 * 코어 프로세스 진입점 — 표준 입출력으로 JSON 줄을 주고받는다. 표준 입력이 끝나면 띄운 Chrome을 닫고 끝난다.
 *
 * 사용법: node core.mjs [임시 폴더]  (프로필이 있는 데이터 폴더는 `CRAWLER_DATA_DIR`, 하이브 워커에서는 `HIVE_CORE_DATA` 아래 `crawler`)
 * 임시 폴더를 안 주면 `TMPDIR` 아래에 만든다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { addOutboundEventListener } from '@autocast/crawler-kit';
import { applyDataDirEnv, resolveDataDir } from '../data-dir.js';
import { redirectConsoleToStderr } from '../stdio-guard.js';
import { createCore } from './engine.js';
import { APP_VERSION, decodeToCore, encodeLine, PROTOCOL, type FromCore, type ToCore } from './protocol.js';

/** 닫기가 걸려도 프로세스는 이 시간 뒤에 끝난다(파이프로 붙인 Chrome은 따라 끝난다). */
const CLOSE_TIMEOUT_MS = 10_000;

// 🔴 표준 출력은 통로 전용이다 — 무엇이 console.info를 써도 표준 오류로 간다.
redirectConsoleToStderr();

const given = process.argv[2];
const workDir = given ?? mkdtempSync(join(tmpdir(), 'jobs-'));
const coreData = process.env.HIVE_CORE_DATA?.trim();
const dataDir = resolveDataDir(coreData ? { ...process.env, HIVE_APP_DATA: coreData } : process.env);
applyDataDirEnv(process.env, dataDir);

const send = (message: FromCore): void => {
  try {
    process.stdout.write(`${encodeLine(message)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if ('id' in message) send({ type: 'failed', id: message.id, message: '코어의 답이 통로 한 줄의 상한을 넘는다', kind: 'error' });
  }
};

mkdirSync(workDir, { recursive: true });
const core = createCore({ dataDir, workDir, env: process.env, log: (m) => console.error(m) }, send);
addOutboundEventListener((event) => {
  if (event.type === 'paused') send({ type: 'paused', host: event.host, until: event.until.getTime(), reason: event.reason, ...(event.detail === undefined ? {} : { detail: event.detail }) });
});

/** 콘솔이 준 외부 접속 제한의 지금 값을 임시 파일로 두고 그것을 쓴다 — 관문은 첫 요청 때 만들어지므로 그 전에 둔다. */
function hello(message: Extract<ToCore, { type: 'hello' }>): void {
  if (message.allowPrivateNetwork) process.env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK = 'true';
  for (const [name, file, content] of [
    ['AUTOCAST_OUTBOUND_PAUSES_FILE', 'pauses.json', message.outbound.pauses],
    ['AUTOCAST_OUTBOUND_HOSTS_FILE', 'hosts.json', message.outbound.hosts],
  ] as const) {
    const path = join(workDir!, file);
    if (content !== null) writeFileSync(path, content);
    process.env[name] = path;
  }
  send({ type: 'ready', protocol: PROTOCOL, version: APP_VERSION, ...(given === undefined ? { dir: relative(process.cwd(), workDir).split(sep).join('/') } : {}) });
}

let closing = false;
const shutdown = (): void => {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), CLOSE_TIMEOUT_MS).unref();
  // 낸 줄이 다 나간 뒤에 끝난다.
  void core.close().finally(() => process.stdout.write('', () => process.exit(0)));
};

/** 까닭을 줄로 알리고 끝난다 — 콘솔이 맡긴 일을 그 까닭으로 낸다. */
const die = (error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  send({ type: 'fatal', message: message.slice(0, 2000) });
  shutdown();
};
process.on('uncaughtException', die);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdout.on('error', shutdown);

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  let message: ToCore;
  try {
    message = decodeToCore(line);
  } catch (error) {
    // 모르는 줄을 받으면 조용히 넘기지 않고 끝난다.
    return die(error);
  }
  if (message.type === 'hello') hello(message);
  else core.receive(message);
});
lines.on('close', shutdown);
