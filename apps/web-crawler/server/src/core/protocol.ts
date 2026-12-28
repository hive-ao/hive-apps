/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import type { SecretTarget } from '@autocast/browser';
import type { LoginKeyNames, NavigationObservation, WebCrawlerConfig } from '@autocast/web-crawler';
import type { FailureKind } from '../failure.js';
import type { ProfileAct } from '../profile-sessions.js';

/** 통로 줄의 뜻이 바뀌면 올린다. */
export const PROTOCOL = 1;

declare const __CRAWLER_VERSION__: string | undefined;
/** 앱 판 — 묶음(`pack.mjs`)이 콘솔과 코어에 같은 값을 박는다. */
export const APP_VERSION: string = typeof __CRAWLER_VERSION__ === 'string' ? __CRAWLER_VERSION__ : 'dev';

/** 한 줄의 상한(바이트). 넘을 수 있는 것은 일 폴더의 파일로 낸다. */
export const LINE_MAX_BYTES = 1024 * 1024;

/** 일 폴더 안의 결과 파일 이름. */
export const RESULT_FILE = 'result.json';

/** 코어가 콘솔에 묻는 것. 🔴 이름과 자리만 싣는다 — 값은 `answer`에만 실린다. */
export type AskRequest =
  | { kind: 'login'; keys: LoginKeyNames; host: string; title: string }
  | { kind: 'api'; names: string[]; host: string; title: string }
  | { kind: 'secret'; name: string; target: SecretTarget };

export type ToCore =
  | { type: 'hello'; protocol: number; version: string; allowPrivateNetwork: boolean; outbound: { pauses: string | null; hosts: string | null } }
  | { type: 'crawl'; id: string; config: WebCrawlerConfig; profile: string | null }
  | { type: 'try'; id: string; config: WebCrawlerConfig; args?: Record<string, unknown>; profile: string }
  | { type: 'profile_open'; id: string; profile: string; url?: string; headed?: boolean }
  | { type: 'profile_act'; id: string; profile_session_id: string; act: ProfileAct }
  | { type: 'profile_close'; id: string; profile_session_id: string }
  | { type: 'profile_list'; id: string }
  | { type: 'cancel'; id: string }
  | { type: 'answer'; ask: string; value?: unknown; error?: { message: string; code?: string } }
  | { type: 'collected'; id: string };

export type FromCore =
  | { type: 'ready'; protocol: number; version: string }
  | { type: 'ask'; ask: string; request: AskRequest }
  | { type: 'login_failed'; fingerprint: string }
  | { type: 'paused'; host: string; until: number; reason: string; detail?: string }
  /** 코어가 스스로(안 쓰임) 닫은 것까지 알린다 — 프로필 잠금은 콘솔에 있다. */
  | { type: 'profile_closed'; profile_session_id: string }
  | { type: 'done'; id: string; value?: unknown; files?: string[]; navigations?: NavigationObservation[] }
  | { type: 'failed'; id: string; message: string; kind: FailureKind; cause?: 'invalid_config' | 'not_found' | 'app_busy' | 'blocked'; hint?: string };

export function encodeLine(message: ToCore | FromCore): string {
  const line = JSON.stringify(message);
  if (Buffer.byteLength(line) > LINE_MAX_BYTES) throw new Error(`통로 한 줄의 상한(${LINE_MAX_BYTES}바이트)을 넘는다: ${message.type}`);
  return line;
}

const FROM_CORE = new Set<string>(['ready', 'ask', 'login_failed', 'paused', 'profile_closed', 'done', 'failed']);
const TO_CORE = new Set<string>(['hello', 'crawl', 'try', 'profile_open', 'profile_act', 'profile_close', 'profile_list', 'cancel', 'answer', 'collected']);

/** 줄을 읽는다. 모르는 종류는 버리지 않고 던진다 — 받는 쪽이 그 일을 실패시킨다. */
function decode(line: string, known: Set<string>): { type: string } {
  const message = JSON.parse(line) as { type?: unknown } | null;
  if (typeof message?.type !== 'string' || !known.has(message.type)) throw new Error(`모르는 통로 줄이다: ${String(message?.type)}`);
  return message as { type: string };
}

export const decodeFromCore = (line: string): FromCore => decode(line, FROM_CORE) as FromCore;
export const decodeToCore = (line: string): ToCore => decode(line, TO_CORE) as ToCore;
