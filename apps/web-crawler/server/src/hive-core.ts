/**
 * 하이브 앱 API로 여는 코어 통로 — 고른 워커에 코어를 띄우고(`core.open`), 번호를 매겨 줄을 주고받고(`core.send`·`core.receive`),
 * 코어가 일 폴더에 쓴 파일을 앱 데이터로 가져온다(`core.get`).
 *
 * 🔴 줄에는 로그인 값이 실린다 — 로그·오류 글·디스크에 줄의 내용을 남기지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-30
 */
import { copyFileSync, mkdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { decodeFromCore, encodeLine, type ToCore } from './core/protocol.js';
import type { CoreLink, CoreTransport } from './core-transport.js';

/** 하이브 앱 API `workers.list`의 한 줄이다. */
export interface HiveWorker {
  id: string;
  name: string;
  main: boolean;
  connected: boolean;
  hasChrome: boolean;
  /** false면 Chrome 유무를 재지 않은 것(서브 워커)이다. */
  chromeKnown: boolean;
  /** 이 앱 코어의 상태 — `none`·`installed`·`outdated`·`installing`·`failed`. 하이브가 안 주면 빈 글. */
  core: string;
  coreError: string;
  /** 워커를 고르지 않은 일이 가는 곳. */
  default: boolean;
}

export interface HiveCore {
  /** 메인 먼저. 못 받으면 던진다. */
  listWorkers(): Promise<HiveWorker[]>;
  /** `worker`(id나 이름)의 코어를 띄우는 통로. */
  transport(worker: string): CoreTransport;
}

/** 429를 기다려 다시 부르는 합의 끝 — 하이브의 한도 창(1분)보다 길어야 한다. */
export const RATE_WAIT_MAX_MS = 3 * 60_000;

export interface RateLimitOptions {
  maxWaitMs: number;
  signal?: AbortSignal;
  /** 처음으로 기다리게 될 때 부른다 — 부른 쪽을 붙잡지 않으려는 곳이 쓴다. */
  onWait?: () => void;
}

/**
 * 하이브 앱 API를 부르고, 429면 `retry-after`만큼 기다려 다시 부른다(429는 하이브가 받지 않은 호출이다).
 * 기다림의 합이 `maxWaitMs`를 넘게 되면 429 답을 그대로 돌려준다. `request`는 부를 때마다 새 시간 제한을 만든다.
 */
export async function pastRateLimit(request: () => Promise<Response>, { maxWaitMs, signal, onWait }: RateLimitOptions): Promise<Response> {
  let waited = 0;
  for (;;) {
    const response = await request();
    if (response.status !== 429) return response;
    const wait = (Number(response.headers.get('retry-after')) || 1) * 1000;
    if (waited + wait > maxWaitMs) return response;
    waited += wait;
    await response.body?.cancel();
    onWait?.();
    await sleep(wait);
    signal?.throwIfAborted();
  }
}

export interface HiveCoreOptions {
  /** 답이 없거나 링크가 끊긴 호출을 다시 부르는 한도. 하이브가 코어를 쥐고 기다리는 5분보다 길어야 한다. */
  retryForMs?: number;
  /** 다시 부르기 전에 쉬는 시간. */
  retryEveryMs?: number;
}

/** `core.get`이 한 번에 받는 경로 수. */
const GET_MAX = 200;
/** `core.send` 한 번에 싣는 줄의 합(하이브 본문 상한 8MB 아래). */
const SEND_BATCH_BYTES = 3 * 1024 * 1024;
const RECEIVE_WAIT_SECONDS = 25;
const COLLECT_DIR = 'core-files';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface CallOptions {
  timeoutMs: number;
  /**
   * 같은 번호·같은 내용으로 다시 불러도 되는 호출인가. `true`면 답 없음·5xx·409(링크 끊김)를 다시 부른다.
   * 429는 아직 받지 않은 호출이라 늘 다시 부른다({@link pastRateLimit}).
   */
  again?: boolean;
  signal?: AbortSignal;
}

/** `HIVE_APP_API`가 없으면 undefined. */
export function createHiveCore(env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = (m) => console.error(m), options: HiveCoreOptions = {}): HiveCore | undefined {
  const api = env.HIVE_APP_API?.trim();
  if (!api) return undefined;
  const base = api.replace(/\/+$/, '');
  const token = env.HIVE_APP_TOKEN?.trim();
  const appData = env.HIVE_APP_DATA?.trim();
  const retryForMs = options.retryForMs ?? 6 * 60_000;
  const retryEveryMs = options.retryEveryMs ?? 1_000;
  // 지난 실행이 비정상으로 끝나 남긴 받은 파일을 치운다.
  if (appData) rmSync(join(appData, COLLECT_DIR), { recursive: true, force: true });

  async function call(method: string, body: unknown, { timeoutMs, again = false, signal }: CallOptions): Promise<Record<string, unknown>> {
    let failingSince: number | undefined;
    for (;;) {
      let response: Response | undefined;
      let text = '';
      try {
        response = await pastRateLimit(
          () =>
            fetch(`${base}/v1/${method}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
              body: JSON.stringify(body),
              signal: signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
            }),
          { maxWaitMs: retryForMs, ...(signal === undefined ? {} : { signal }) },
        );
        text = await response.text();
      } catch (error) {
        response = undefined;
        text = error instanceof Error ? error.message : String(error);
      }
      signal?.throwIfAborted();
      if (response?.ok) return JSON.parse(text) as Record<string, unknown>;
      const reason = text.trim() || `HTTP ${response?.status}`;
      const transient = response === undefined || response.status === 409 || response.status >= 500;
      failingSince ??= Date.now();
      if (!again || !transient || Date.now() - failingSince >= retryForMs) throw new Error(reason);
      await sleep(retryEveryMs);
      signal?.throwIfAborted();
    }
  }

  async function listWorkers(): Promise<HiveWorker[]> {
    const body = await call('workers.list', {}, { timeoutMs: 10_000 });
    if (!Array.isArray(body.workers)) throw new Error('하이브가 워커 목록을 주지 않았다');
    return (body.workers as Record<string, unknown>[]).flatMap((w) =>
      typeof w.id === 'string' && typeof w.name === 'string'
        ? [
            {
              id: w.id,
              name: w.name,
              main: w.main === true,
              connected: w.connected === true,
              hasChrome: w.has_chrome === true,
              chromeKnown: w.chrome_known === true,
              core: typeof w.core === 'string' ? w.core : '',
              coreError: typeof w.core_error === 'string' ? w.core_error : '',
              default: w.default === true,
            },
          ]
        : [],
    );
  }

  function transport(worker: string): CoreTransport {
    return (events): CoreLink => {
      const abort = new AbortController();
      const queue: string[] = [];
      /** `jobId`와 상대 경로 → 앱 데이터에 가져온 파일. */
      const fetched = new Map<string, string>();
      let channel = '';
      /** 코어가 일 폴더를 두는 곳(코어의 작업 폴더 기준). */
      let jobsDir = '';
      let nextSeq = 1;
      let sending = false;
      let failed = false;

      const fail = (reason: string): void => {
        if (failed || abort.signal.aborted) return;
        failed = true;
        events.closed(reason, true);
      };
      const failOn = (error: unknown): void => fail(error instanceof Error ? error.message : String(error));

      // 🔴 여는 호출은 도중에 끊지 않는다 — 답을 못 받으면 통로가 열린 채 남는다.
      const opened = call('core.open', { worker }, { timeoutMs: 150_000 }).then((body) => {
        if (typeof body.channel_id !== 'string') throw new Error('하이브가 코어 통로를 주지 않았다');
        channel = body.channel_id;
      });

      const pump = async (): Promise<void> => {
        if (sending) return;
        sending = true;
        try {
          await opened;
          while (queue.length > 0 && !failed && !abort.signal.aborted) {
            let count = 1;
            for (let size = queue[0]!.length; count < queue.length && size + queue[count]!.length < SEND_BATCH_BYTES; count += 1) size += queue[count]!.length;
            const answer = await call('core.send', { channel_id: channel, seq: nextSeq, lines: queue.slice(0, count) }, { timeoutMs: 30_000, again: true, signal: abort.signal });
            // 닫힌 까닭은 받는 쪽이 남은 줄을 다 받은 뒤에 알린다.
            if (answer.closed === true) return;
            const accepted = Number(answer.next) - nextSeq;
            queue.splice(0, accepted);
            nextSeq += accepted;
            if (accepted === 0) await sleep(200);
          }
        } catch (error) {
          failOn(error);
        } finally {
          sending = false;
        }
      };

      const receive = async (): Promise<void> => {
        try {
          await opened;
          let after = 0;
          while (!abort.signal.aborted) {
            const startedAt = Date.now();
            const answer = await call('core.receive', { channel_id: channel, after, wait: RECEIVE_WAIT_SECONDS }, { timeoutMs: (RECEIVE_WAIT_SECONDS + 20) * 1000, again: true, signal: abort.signal });
            const lines = Array.isArray(answer.lines) ? (answer.lines as { seq: number; line: string }[]) : [];
            for (const { seq, line } of lines) {
              after = seq;
              const message = decodeFromCore(line);
              if (message.type === 'ready') jobsDir = message.dir ?? '';
              events.message(message);
            }
            if (answer.closed === true) return fail(typeof answer.reason === 'string' && answer.reason !== '' ? answer.reason : '코어 통로가 닫혔다');
            if (lines.length === 0 && Date.now() - startedAt < 100) await sleep(100);
          }
        } catch (error) {
          failOn(error);
        }
      };
      void receive();

      const prepare = async (jobId: string, paths: string[]): Promise<void> => {
        const wanted = paths.filter((path) => !fetched.has(`${jobId}\0${path}`));
        for (let from = 0; from < wanted.length; from += GET_MAX) {
          const chunk = wanted.slice(from, from + GET_MAX);
          const answer = await call('core.get', { channel_id: channel, paths: chunk.map((path) => posix.join(jobsDir, jobId, path)) }, { timeoutMs: 15 * 60_000, again: true, signal: abort.signal });
          const files = Array.isArray(answer.files) ? (answer.files as { path: string }[]) : [];
          if (files.length !== chunk.length) throw new Error('하이브가 코어의 파일을 다 주지 않았다');
          chunk.forEach((path, i) => fetched.set(`${jobId}\0${path}`, files[i]!.path));
        }
      };

      return {
        send(message: ToCore) {
          queue.push(encodeLine(message));
          void pump();
        },
        prepare,
        async take(jobId, path, to) {
          await prepare(jobId, [path]);
          const from = fetched.get(`${jobId}\0${path}`)!;
          fetched.delete(`${jobId}\0${path}`);
          mkdirSync(dirname(to), { recursive: true });
          try {
            renameSync(from, to);
          } catch {
            // 다른 디스크다.
            copyFileSync(from, to);
            rmSync(from, { force: true });
          }
        },
        async close() {
          abort.abort(new Error('코어 통로를 닫는다'));
          await opened.catch(() => undefined);
          if (channel === '') return;
          await call('core.close', { channel_id: channel }, { timeoutMs: 15_000 }).catch((error: unknown) => log(`코어 통로 닫기 실패: ${error instanceof Error ? error.message : String(error)}`));
          if (!appData) return;
          rmSync(join(appData, COLLECT_DIR, channel), { recursive: true, force: true });
          try {
            rmdirSync(join(appData, COLLECT_DIR));
          } catch {
            // 다른 통로가 받은 파일이 있다.
          }
        },
      };
    };
  }

  return { listWorkers, transport };
}
