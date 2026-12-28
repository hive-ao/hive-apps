/**
 * 코어 — 페이지를 열고 뽑고 내려받는다. 통로 줄을 받아 일하고 줄로 답한다. 하이브·작업 기록은 모른다(알림·키·저장은 콘솔).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ChromeNotFoundError, SecretError, setDefaultSecretResolver, type SecretResolver } from '@autocast/browser';
import {
  applyArgsToUrl,
  executeWebCrawler,
  isSafeCrawlUrl,
  previewWebCrawler,
  type BrowserLauncher,
  type BrowserOptions,
  type CollectionResult,
  type LoginKeyProvider,
  type NavigationObservation,
  type WebCrawlerConfig,
} from '@autocast/web-crawler';
import { resolveProfileDir } from '../data-dir.js';
import { InputError } from '../errors.js';
import { classifyFailure, judgeResults } from '../failure.js';
import { downloadFiles, downloadKeys } from '../file-download.js';
import { ProfileSessions } from '../profile-sessions.js';
import { CancellableLauncher, CookieCapturingLauncher, PipedLauncher } from './launchers.js';
import { listProfileDirs } from './profile-list.js';
import { RESULT_FILE, type AskRequest, type FromCore, type ToCore } from './protocol.js';

/** 수집을 돌리는 함수다. `launcher`를 주면 그것으로 브라우저를 띄운다. */
export type CrawlExecutor = (options: { config: WebCrawlerConfig; browserOptions: BrowserOptions; launcher?: BrowserLauncher; loginKeys?: LoginKeyProvider; onNavigation?: (observation: NavigationObservation) => void }) => Promise<CollectionResult[]>;

export interface CoreOptions {
  /** 프로필이 있는 앱 데이터 폴더. */
  dataDir: string;
  /** 일마다의 임시 폴더를 두는 곳. 코어가 끝날 때 통째로 지운다. */
  workDir: string;
  env: NodeJS.ProcessEnv;
  /** 시험에서 바꿔 끼운다. 주면 브라우저를 감싸지 않는다. */
  execute?: CrawlExecutor;
  /** 프로필 세션이 브라우저를 띄우는 방법(시험에서 바꿔 끼운다). */
  launcher?: BrowserLauncher;
  /** 이 PC가 아닌 브라우저로 도는 설정이면 그 launcher를, 아니면 undefined를 돌려준다. */
  launcherFor?: (config: WebCrawlerConfig) => BrowserLauncher | undefined;
  profileIsSafe?: (url: string) => Promise<boolean>;
  profileIdleMs?: number;
  log?: (message: string) => void;
}

export interface Core {
  receive(message: ToCore): void;
  /** 도는 일의 브라우저와 열린 세션을 모두 닫고 임시 폴더를 지운다. */
  close(): Promise<void>;
}

interface Running {
  abort: AbortController;
  launcher?: CancellableLauncher;
  done: Promise<void>;
}

const posix = (path: string): string => path.split(sep).join('/');

export function createCore(options: CoreOptions, send: (message: FromCore) => void): Core {
  const running = new Map<string, Running>();
  const asks = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  const ask = <T>(request: AskRequest): Promise<T> => {
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      asks.set(id, { resolve: resolve as (value: unknown) => void, reject });
      send({ type: 'ask', ask: id, request });
    });
  };
  const loginKeys: LoginKeyProvider = {
    credentials: (keys, context) => ask({ kind: 'login', keys, host: context.host, title: context.title }),
    secrets: (names, context) => ask({ kind: 'api', names, host: context.host, title: context.title }),
    reportFailure: (fingerprint) => send({ type: 'login_failed', fingerprint }),
  };
  const resolver: SecretResolver = { resolve: (name, target) => ask<string>({ kind: 'secret', name, target }) };
  setDefaultSecretResolver(resolver);

  const profiles = new ProfileSessions({
    dataDir: options.dataDir,
    resolver,
    env: options.env,
    // 프로필 잠금은 콘솔의 줄 세우기가 쥔다.
    acquireProfile: () => () => undefined,
    onClosed: (id) => send({ type: 'profile_closed', profile_session_id: id }),
    launcher: options.launcher ?? new PipedLauncher(),
    ...(options.profileIdleMs === undefined ? {} : { idleMs: options.profileIdleMs }),
    ...(options.profileIsSafe === undefined ? {} : { isSafe: options.profileIsSafe }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const jobDir = (id: string): string => join(options.workDir, id);
  const writeResult = (id: string, value: unknown): void => {
    mkdirSync(jobDir(id), { recursive: true });
    writeFileSync(join(jobDir(id), RESULT_FILE), JSON.stringify(value));
  };

  async function crawl(id: string, config: WebCrawlerConfig, profile: string | null, job: Running): Promise<void> {
    const execute = options.execute ?? ((o) => executeWebCrawler({ ...o, requestGuard: (url) => isSafeCrawlUrl(url) }));
    const observations: NavigationObservation[] = [];
    try {
      const remote = options.launcherFor?.(config);
      // 프로필 이름이 있으면 그 프로필을, 없으면 빈 임시 프로필로 뜬다. 빌린 Chrome의 프로필은 그 PC가 정한다.
      const browserOptions: BrowserOptions = remote !== undefined || !profile ? {} : { userDataDir: resolveProfileDir(options.dataDir, profile) };
      if (options.execute === undefined) job.launcher = new CancellableLauncher(remote ?? new PipedLauncher());
      const base = job.launcher ?? remote;
      const capturing = downloadKeys(config).size > 0 ? new CookieCapturingLauncher(base) : undefined;
      const launcher = capturing ?? base;
      const results = await execute({ config, browserOptions, loginKeys, onNavigation: (o) => observations.push(o), ...(launcher === undefined ? {} : { launcher }) });
      job.abort.signal.throwIfAborted();
      const files: string[] = [];
      // 🔴 성공이 아닐 결과의 파일은 받지 않는다 — 판정은 콘솔이 하지만 사이트에 헛 요청을 보내지 않는다.
      if (capturing !== undefined && judgeResults(results, config.collectionConfigs, config.shapeCheck ?? true).length === 0) {
        const downloaded = await downloadFiles({ config, results, baseUrl: applyArgsToUrl(config.url, config.args), dir: join(jobDir(id), 'files'), cookies: capturing.cookies, signal: job.abort.signal });
        const inside = (path: string): string => (path === '' ? '' : posix(relative(jobDir(id), path)));
        for (const file of downloaded) file.localPath = inside(file.localPath);
        const columns = new Set([...downloadKeys(config)].map((key) => `${key}_localPath`));
        for (const collection of results)
          for (const row of collection.extractions) for (const cell of row) if (columns.has(cell.dataKey)) cell.dataValue = inside(cell.dataValue ?? '');
        files.push(...downloaded.map((f) => f.localPath).filter((path) => path !== ''));
        writeResult(id, { results, files: downloaded });
      } else writeResult(id, { results, files: [] });
      job.abort.signal.throwIfAborted();
      send({ type: 'done', id, files, navigations: observations });
    } catch (error) {
      send({ type: 'failed', id, message: error instanceof Error ? error.message : String(error), kind: classifyFailure(error, observations) });
    }
  }

  async function tryCrawl(id: string, config: WebCrawlerConfig, args: Record<string, unknown> | undefined, profile: string, job: Running): Promise<void> {
    let raw: CollectionResult[] = [];
    try {
      job.launcher = new CancellableLauncher(new PipedLauncher());
      const preview = await previewWebCrawler({
        config,
        ...(args === undefined ? {} : { args }),
        launcher: job.launcher,
        browserOptions: { userDataDir: resolveProfileDir(options.dataDir, profile) },
        requestGuard: (url) => isSafeCrawlUrl(url),
        loginKeys,
        onCollections: (collections) => (raw = collections),
      });
      writeResult(id, { preview, raw });
      send({ type: 'done', id });
    } catch (error) {
      send({ type: 'failed', id, message: error instanceof Error ? error.message : String(error), kind: classifyFailure(error), ...(error instanceof ChromeNotFoundError ? { hint: error.hint } : {}) });
    }
  }

  function start(id: string, work: (job: Running) => Promise<void>): void {
    const job: Running = { abort: new AbortController(), done: Promise.resolve() };
    running.set(id, job);
    job.done = work(job).finally(() => running.delete(id));
  }

  /** 프로필 동작 하나 — 값이나 입력 오류로 답한다. */
  function reply(id: string, work: () => unknown): void {
    void (async () => {
      try {
        send({ type: 'done', id, value: await work() });
      } catch (error) {
        const input = error instanceof InputError ? error : undefined;
        send({
          type: 'failed',
          id,
          message: error instanceof Error ? error.message : String(error),
          kind: 'error',
          ...(input === undefined ? {} : { cause: input.cause, ...(input.hint === undefined ? {} : { hint: input.hint }) }),
        });
      }
    })();
  }

  async function cancel(id: string): Promise<void> {
    const job = running.get(id);
    if (job === undefined) return;
    job.abort.abort(new Error('취소한 작업이다'));
    await job.launcher?.cancel();
  }

  return {
    receive(message) {
      switch (message.type) {
        case 'crawl':
          return start(message.id, (job) => crawl(message.id, message.config, message.profile, job));
        case 'try':
          return start(message.id, (job) => tryCrawl(message.id, message.config, message.args, message.profile, job));
        case 'cancel':
          return void cancel(message.id);
        case 'collected':
          return rmSync(jobDir(message.id), { recursive: true, force: true });
        case 'answer': {
          const waiting = asks.get(message.ask);
          if (waiting === undefined) return;
          asks.delete(message.ask);
          if (message.error === undefined) return waiting.resolve(message.value);
          const { code, message: text } = message.error;
          return waiting.reject(code === 'SECRET_MISSING' || code === 'SECRET_NOT_ALLOWED' ? new SecretError(code, text) : new Error(text));
        }
        case 'profile_open':
          return reply(message.id, () => profiles.open({ profile: message.profile, ...(message.url === undefined ? {} : { url: message.url }), ...(message.headed === undefined ? {} : { headed: message.headed }) }));
        case 'profile_act':
          return reply(message.id, () => profiles.act(message.profile_session_id, message.act));
        case 'profile_close':
          return reply(message.id, () => profiles.close(message.profile_session_id));
        case 'profile_list':
          return reply(message.id, () => listProfileDirs(options.dataDir));
        case 'hello':
          // 판 확인과 받은 값 두기는 통로를 연 쪽이 한다.
          return;
      }
    },
    async close() {
      for (const waiting of asks.values()) waiting.reject(new Error('코어를 닫는다'));
      asks.clear();
      const jobs = [...running.values()];
      await Promise.allSettled([...running.keys()].map(cancel));
      await Promise.allSettled([profiles.closeAll(), ...jobs.map((j) => j.done)]);
      rmSync(options.workDir, { recursive: true, force: true });
    },
  };
}
