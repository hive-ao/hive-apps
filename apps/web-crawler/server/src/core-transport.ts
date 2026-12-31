/**
 * 콘솔이 코어를 부르는 길 — 콘솔은 {@link CoreTransport}만 안다. 구현은 셋이다: 하이브 앱 API(`hive-core.ts`), 같은 PC의 자식 프로세스(하이브 밖), 같은 프로세스 안(시험).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DATA_LAYOUT } from './data-dir.js';
import { createCore, type CoreOptions } from './core/engine.js';
import { APP_VERSION, decodeFromCore, decodeToCore, encodeLine, PROTOCOL, type AskRequest, type FromCore, type ToCore } from './core/protocol.js';
import { InputError } from './errors.js';
import type { FailureKind } from './failure.js';

export interface CoreEvents {
  message(message: FromCore): void;
  /** 콘솔이 닫지 않았는데 통로가 끊겼다. `whole`이면 `reason`이 그대로 실패 글이다. */
  closed(reason: string, whole?: boolean): void;
}

export interface CoreLink {
  send(message: ToCore): void;
  /** 곧 {@link take}할 파일들을 한 번에 가져와 둔다. 옮겨 오는 값이 없는 통로는 두지 않는다. */
  prepare?(jobId: string, paths: string[]): Promise<void>;
  /** 일 폴더의 파일(상대 경로)을 `to`로 옮겨 온다. */
  take(jobId: string, path: string, to: string): Promise<void>;
  close(): Promise<void>;
}

export type CoreTransport = (events: CoreEvents) => CoreLink;

const newWorkDir = (dataDir: string): string => join(dataDir, DATA_LAYOUT.tmp, `core-${randomUUID()}`);

async function takeFile(workDir: string, jobId: string, path: string, to: string): Promise<void> {
  const root = resolve(workDir, jobId);
  const from = resolve(root, path);
  if (!from.startsWith(root + sep)) throw new Error(`일 폴더 밖의 파일이다: ${path}`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}

/** 코어를 이 프로세스 안에서 돈다. 줄은 자식 프로세스와 똑같이 글로 바꿔 건넨다. */
export function inProcessCore(options: Omit<CoreOptions, 'workDir'>): CoreTransport {
  return (events) => {
    const workDir = newWorkDir(options.dataDir);
    let open = true;
    const deliver = (message: FromCore): void => {
      const line = encodeLine(message);
      queueMicrotask(() => open && events.message(decodeFromCore(line)));
    };
    const core = createCore({ ...options, workDir }, deliver);
    return {
      send(message) {
        const line = encodeLine(message);
        queueMicrotask(() => {
          if (!open) return;
          const received = decodeToCore(line);
          if (received.type === 'hello') deliver({ type: 'ready', protocol: PROTOCOL, version: APP_VERSION });
          else core.receive(received);
        });
      },
      take: (jobId, path, to) => takeFile(workDir, jobId, path, to),
      async close() {
        open = false;
        await core.close();
      },
    };
  };
}

/** 코어가 볼 환경 — 하이브 접속 값과 매크로 비밀은 넘기지 않는다(필요할 때 `ask`로 받는다). */
function coreEnv(env: NodeJS.ProcessEnv, dataDir: string): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !name.startsWith('HIVE_') && !name.startsWith('CRAWLER_SECRET_'));
  return { ...Object.fromEntries(kept), CRAWLER_DATA_DIR: dataDir };
}

/** 코어를 같은 PC의 자식 프로세스로 띄운다. */
export function childProcessCore(options: { entry: string; dataDir: string; env: NodeJS.ProcessEnv }): CoreTransport {
  return (events) => {
    const workDir = newWorkDir(options.dataDir);
    const child = spawn(process.execPath, [options.entry, workDir], { env: coreEnv(options.env, options.dataDir), stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let closing = false;
    let spawnError: string | undefined;
    const exited = new Promise<void>((done) => {
      child.on('error', (error) => (spawnError = error.message));
      child.on('close', (code, signal) => {
        done();
        if (!closing) events.closed(spawnError ?? (signal === null ? `종료 코드 ${code}` : `신호 ${signal}`));
      });
    });
    // 코어가 먼저 끝나면 쓰기가 실패한다 — 끝남은 `close`가 알린다.
    child.stdin.on('error', () => undefined);
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      try {
        events.message(decodeFromCore(line));
      } catch (error) {
        spawnError = error instanceof Error ? error.message : String(error);
        child.kill();
      }
    });
    return {
      send: (message) => void child.stdin.write(`${encodeLine(message)}\n`),
      take: (jobId, path, to) => takeFile(workDir, jobId, path, to),
      async close() {
        closing = true;
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), 15_000);
        await exited;
        clearTimeout(timer);
        // 코어가 강제로 죽었으면 임시 폴더가 남아 있다.
        rmSync(workDir, { recursive: true, force: true });
      },
    };
  };
}

/** 코어가 실패로 답했다. 까닭 가르기(`kind`)는 코어가 한다. */
export class CoreFailure extends Error {
  constructor(
    message: string,
    readonly kind: FailureKind,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export type CoreDone = Extract<FromCore, { type: 'done' }>;
export type CoreRequest = Extract<ToCore, { type: 'crawl' | 'try' | 'profile_open' | 'profile_act' | 'profile_close' | 'profile_list' | 'profile_delete' }>;

export interface CoreClientOptions {
  transport: CoreTransport;
  /** 새 통로를 열 때 실어 보내는 값. */
  hello: () => Omit<Extract<ToCore, { type: 'hello' }>, 'type' | 'protocol' | 'version'>;
  answer: (request: AskRequest) => Promise<unknown>;
  loginFailed: (fingerprint: string) => void | Promise<void>;
  paused: (event: Extract<FromCore, { type: 'paused' }>) => void;
  profileClosed: (sessionId: string) => void;
}

interface Connection {
  link: CoreLink;
  ready: Promise<void>;
  becameReady: () => void;
  failReady: (error: Error) => void;
  pending: Map<string, { resolve: (done: CoreDone) => void; reject: (error: Error) => void }>;
  sessions: Set<string>;
}

/**
 * 콘솔 쪽 통로 관리 — 맡길 일이 생기면 코어를 열고, 도는 일과 열린 프로필 세션이 모두 없어지면 닫는다.
 * 🔴 {@link run}이 끝난 일은 결과를 다 받은 뒤 {@link release}해야 한다 — 그때까지 코어가 그 일 폴더를 갖는다.
 */
export class CoreClient {
  private connection: Connection | undefined;
  private readonly closing = new Set<Promise<void>>();

  constructor(private readonly options: CoreClientOptions) {}

  async run(request: CoreRequest): Promise<CoreDone> {
    const connection = this.connect();
    const answered = new Promise<CoreDone>((resolve, reject) => connection.pending.set(request.id, { resolve, reject }));
    answered.catch(() => undefined);
    this.post(connection, request);
    return answered;
  }

  cancel(id: string): void {
    const connection = this.connection;
    if (connection?.pending.has(id)) this.post(connection, { type: 'cancel', id });
  }

  take(id: string, path: string, to: string): Promise<void> {
    if (this.connection === undefined) return Promise.reject(new Error('코어 통로가 닫혔다'));
    return this.connection.link.take(id, path, to);
  }

  prepare(id: string, paths: string[]): Promise<void> {
    return this.connection?.link.prepare?.(id, paths) ?? Promise.resolve();
  }

  /** 열려 있는 통로에만 알린다 — 새로 여는 통로는 `hello`로 받는다. */
  tell(message: ToCore): void {
    if (this.connection !== undefined) this.post(this.connection, message);
  }

  release(id: string): void {
    const connection = this.connection;
    if (connection === undefined || !connection.pending.delete(id)) return;
    this.post(connection, { type: 'collected', id });
    void connection.ready.then(() => this.closeIfIdle(connection)).catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.connection !== undefined) this.drop(this.connection, '코어를 닫는다');
    await Promise.allSettled([...this.closing]);
  }

  private post(connection: Connection, message: ToCore): void {
    // 보내는 순서는 부른 순서 그대로다.
    void connection.ready
      .then(() => connection.link.send(message))
      .catch((error: unknown) => {
        if ('id' in message) connection.pending.get(message.id)?.reject(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private connect(): Connection {
    if (this.connection !== undefined) return this.connection;
    let becameReady!: () => void;
    let failReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      becameReady = resolve;
      failReady = reject;
    });
    ready.catch(() => undefined);
    const connection = { ready, becameReady, failReady, pending: new Map(), sessions: new Set<string>() } as unknown as Connection;
    connection.link = this.options.transport({
      message: (message) => this.receive(connection, message),
      closed: (reason, whole) => this.drop(connection, whole ? reason : `코어 프로세스가 끝났다(${reason})`),
    });
    this.connection = connection;
    connection.link.send({ type: 'hello', protocol: PROTOCOL, version: APP_VERSION, ...this.options.hello() });
    return connection;
  }

  private receive(connection: Connection, message: FromCore): void {
    switch (message.type) {
      case 'ready':
        if (message.protocol === PROTOCOL && message.version === APP_VERSION) return connection.becameReady();
        return this.drop(connection, `콘솔(${APP_VERSION})과 코어(${message.version})의 판이 다르다`);
      case 'fatal':
        return this.drop(connection, `코어가 끝났다: ${message.message}`);
      case 'ask':
        return void this.answer(connection, message.ask, message.request);
      case 'login_failed':
        return void this.options.loginFailed(message.fingerprint);
      case 'paused':
        return this.options.paused(message);
      case 'profile_closed':
        connection.sessions.delete(message.profile_session_id);
        this.options.profileClosed(message.profile_session_id);
        return this.closeIfIdle(connection);
      case 'done': {
        const opened = (message.value as { profile_session_id?: unknown; idle_close_minutes?: unknown } | undefined) ?? {};
        if (typeof opened.profile_session_id === 'string' && opened.idle_close_minutes !== undefined) connection.sessions.add(opened.profile_session_id);
        return connection.pending.get(message.id)?.resolve(message);
      }
      case 'failed':
        return connection.pending.get(message.id)?.reject(message.cause === undefined ? new CoreFailure(message.message, message.kind, message.hint) : new InputError(message.message, message.cause, message.hint));
    }
  }

  private async answer(connection: Connection, ask: string, request: AskRequest): Promise<void> {
    try {
      this.post(connection, { type: 'answer', ask, value: await this.options.answer(request) });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      this.post(connection, { type: 'answer', ask, error: { message: error instanceof Error ? error.message : String(error), ...(typeof code === 'string' ? { code } : {}) } });
    }
  }

  private closeIfIdle(connection: Connection): void {
    if (this.connection === connection && connection.pending.size === 0 && connection.sessions.size === 0) this.drop(connection, '할 일이 없다');
  }

  /** 통로를 버린다 — 기다리던 일은 까닭과 함께 실패하고 열린 세션은 닫힌 것이 된다. 다음 일은 새 코어를 연다. */
  private drop(connection: Connection, reason: string): void {
    if (this.connection !== connection) return;
    this.connection = undefined;
    const error = new Error(reason);
    connection.failReady(error);
    for (const waiting of connection.pending.values()) waiting.reject(error);
    for (const sessionId of connection.sessions) this.options.profileClosed(sessionId);
    const closed = connection.link.close().catch(() => undefined);
    this.closing.add(closed);
    void closed.then(() => this.closing.delete(closed));
  }
}
