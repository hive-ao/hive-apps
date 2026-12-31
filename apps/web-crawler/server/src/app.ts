/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-08
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SecretError, type BrowserLauncher, type SecretResolver } from '@autocast/browser';
import { applyArgsToUrl, buildExtractionScript, HumanBrowserPayloadError, inferValueShapesFromTable, webCrawlerConfigRequestSchema, type CollectionResult, type PreviewResult, type LoginKeyProvider, type NavigationObservation, type WebCrawlerConfig } from '@autocast/web-crawler';
import { RESULT_FILE, type AskRequest } from './core/protocol.js';
import { createHiveCore, type HiveCore, type HiveWorker } from './hive-core.js';
import { keepPause } from './core/pauses.js';
import { childProcessCore, CoreClient, CoreFailure, inProcessCore, type CoreTransport } from './core-transport.js';
import { applyDataDirEnv, DATA_LAYOUT, resolveDataDir } from './data-dir.js';
import { clipCell, DEFAULT_MAX_PARALLEL, HEAD_ROWS, JobRunner, type CrawlExecutor, type FullResult, type JobSummary } from './job-runner.js';
import { findConfigs, type ConfigMatch } from './config-find.js';
import { CrawlFailure, InputError } from './errors.js';
import { classifyFailure, FAILURE_HINTS, judgeResults, ShapeMismatchError } from './failure.js';
import { assertProfileName, noProfileSession, profileBusy, type ProfileAct, type ProfileSessions } from './profile-sessions.js';
import { createHiveKeysTransport, HiveLoginKeys } from './hive-keys.js';
import { createNotifier, type Notifier } from './notify.js';
import { Store, type JobRecord } from './store.js';

export { InputError };

/** 시크릿 이름의 접두어다. 설정(매크로)이 `process.env` 아무 변수나 읽어 가지 못하게 이 접두어가 붙은 것만 준다. */
export const SECRET_ENV_PREFIX = 'CRAWLER_SECRET_';

/** `CRAWLER_SECRET_` 접두어 환경 변수만 내주는 시크릿 해석기다. 접두어가 없는 이름은 거절한다. */
export class PrefixedEnvSecretResolver implements SecretResolver {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async resolve(name: string): Promise<string> {
    if (!name.startsWith(SECRET_ENV_PREFIX)) throw new SecretError('SECRET_NOT_ALLOWED', `시크릿 ${name}은(는) 이 자리에서 쓸 수 없습니다(이름은 ${SECRET_ENV_PREFIX}로 시작해야 한다).`);
    const value = this.env[name];
    if (!value) throw new SecretError('SECRET_MISSING', `시크릿 ${name}이(가) 없습니다.`);
    return value;
  }
}

const readIfAny = (path: string | undefined): string | null => (path && existsSync(path) ? readFileSync(path, 'utf8') : null);

/** `CRAWLER_MAX_PARALLEL` 값을 읽는다 — 양의 정수만 받고 아니면 기본값이다. */
function parseMaxParallel(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_MAX_PARALLEL;
}

/** 호출 인자 `notify`는 boolean만 받는다 — HTTP 본문의 `"false"` 같은 값이 「알림」으로 읽히지 않게. */
function assertNotify(notify: unknown): void {
  if (notify !== undefined && typeof notify !== 'boolean') throw new InputError('notify는 true나 false여야 한다');
}

const WORKERS_CACHE_MS = 10_000;

/** `profile_delete`의 `warning`에 그대로 적어야 하는 글 — 하이브의 허락 글은 인자만 보여 주므로 사람이 인자에서 읽는다. */
export const PROFILE_DELETE_WARNING = '이 프로필의 로그인이 사라지고 되살릴 수 없다';

/** 설정이 안 적으면 쓰는 값 — 수집기는 둘 다 없어도 돈다. 설정이 짧아지도록 파싱 전에 채운다(`config_schema`도 필수로 적지 않는다). */
export const CONFIG_DEFAULTS = { timeout: 30000, maxConcurrency: 1 } as const;

/** 설정 본문이 객체이면 {@link CONFIG_DEFAULTS}를 채운 사본을 낸다. 객체가 아니면 그대로(스키마가 거절한다). */
function withDefaults(config: unknown): unknown {
  return typeof config === 'object' && config !== null && !Array.isArray(config) ? { ...CONFIG_DEFAULTS, ...(config as object) } : config;
}

/** 시험 수집 결과다 — 행 수 + 앞 몇 행만 낸다(시험은 저장하지 않으므로 전 행·파일 경로는 없다). */
export interface TryResult {
  title: string;
  url: string;
  elapsedMs: number;
  rows_total: number;
  collections: { dataKey: string; dataName: string; rowCount: number; headers: unknown[]; head: Record<string, unknown>[] }[];
  suggestedValueShapes: Record<string, ReturnType<typeof inferValueShapesFromTable>>;
}

/** 화면의 설정 목록 한 줄이다. */
export interface UiConfigRow {
  name: string;
  title: string;
  url: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastOkAt: string | null;
  rowCount: number | null;
  lastFailure: { kind: string; message: string; hint: string } | null;
  running: boolean;
}

/** 작업 상태 응답이다 — 요약은 JSON으로 풀어 싣는다. */
export interface JobView {
  id: string;
  state: JobRecord['state'];
  title: string;
  configName: string | null;
  createdAt: string;
  finishedAt: string | null;
  error: string | null;
  /** 실패의 까닭 — `blocked`·`captcha`·`login-required`·`structure-changed`·`timeout`·`error`. 실패가 아니면 `null`. */
  failureKind: string | null;
  summary: JobSummary | null;
  /** 결과를 남기는 작업인가. `false`면 휘발 — 결과는 메모리에 잠깐만 있다. */
  persisted: boolean;
  expiresAt: string | null;
  /** 보존 기간이 지나 결과·파일을 지운 작업이다. */
  purged: boolean;
  /** 끝났는데 결과를 읽을 수 없는 까닭(휘발 시간이 지남·보존 기간이 지남). 읽을 수 있거나 아직 안 끝났으면 `null`. */
  resultGone: string | null;
}

function toView(job: JobRecord, volatile?: { summary: JobSummary }): JobView {
  const summary = job.summary === null ? (volatile?.summary ?? null) : (JSON.parse(job.summary) as JobSummary);
  const { persist, ...rest } = job;
  let resultGone: string | null = null;
  if (job.state === 'done' && summary === null) resultGone = job.purged ? '보존 기간이 지나 지웠다' : '휘발 결과의 보관 시간(1시간)이 지났다(저장하려면 collect_save를 쓴다)';
  return { ...rest, persisted: persist, summary, resultGone };
}

export interface AppOptions {
  env?: NodeJS.ProcessEnv;
  dataDir?: string;
  notify?: Notifier;
  execute?: CrawlExecutor;
  /** 로그인 키 공급자. 기본은 하이브 키 관리(`HIVE_APP_API`)에서 읽는 {@link HiveLoginKeys}(시험이 바꿔 끼운다). */
  loginKeys?: LoginKeyProvider;
  /** 고른 워커에 코어를 띄우는 쪽. 기본은 `coreEntry`를 줬을 때의 하이브 앱 API(`HIVE_APP_API`)다(시험이 바꿔 끼운다). */
  hive?: HiveCore;
  /** 동시에 도는 수집 수 상한. 기본은 환경 변수 `CRAWLER_MAX_PARALLEL`, 없으면 3. */
  maxParallel?: number;
  /** 로그인 프로필 세션이 브라우저를 띄우는 방법. 기본은 Puppeteer(시험에서 바꿔 끼운다). */
  launcher?: BrowserLauncher;
  /** 프로필 세션이 안 쓰이면 스스로 닫는 시간(밀리초). 기본은 환경 변수 `CRAWLER_PROFILE_IDLE_MINUTES`, 없으면 10분. */
  profileIdleMs?: number;
  /** 프로필 세션의 요청마다 주소를 거르는 판정. 기본은 `isSafeCrawlUrl`(시험이 바꿔 끼운다). */
  profileIsSafe?: (url: string) => Promise<boolean>;
  log?: (message: string) => void;
  /** 하이브 밖에서 쓸 코어 진입점 파일. 주면 코어를 자식 프로세스로 띄우고, 없으면 이 프로세스 안에서 돈다(시험). */
  coreEntry?: string;
}

/**
 * 프로필 세션의 콘솔 쪽 — 브라우저는 코어가 쥐고, 같은 프로필의 수집을 기다리게 하는 잠금은 여기서 쥔다.
 */
class ConsoleProfiles {
  private readonly sessions = new Map<string, { core: CoreClient; release: () => void }>();
  /** 여는 답보다 닫힘이 먼저 온 세션. */
  private readonly closedEarly = new Set<string>();

  constructor(
    /** `worker`를 정해 그 코어와 프로필 잠금을 잡는다. 이미 쓰는 중이면 잠금이 `undefined`다. */
    private readonly acquire: (worker: string | undefined, profile: string) => Promise<{ core: CoreClient; release: (() => void) | undefined }>,
  ) {}

  /** 열려 있는 세션 수(시험·진단용). */
  get size(): number {
    return this.sessions.size;
  }

  async open(input: { profile: string; url?: string; headed?: boolean; worker?: string }): ReturnType<ProfileSessions['open']> {
    const { worker, ...request } = input;
    assertProfileName(request.profile);
    const { core, release } = await this.acquire(worker, request.profile);
    if (release === undefined) throw profileBusy(request.profile);
    try {
      const opened = await this.send<Awaited<ReturnType<ProfileSessions['open']>>>(core, { type: 'profile_open', id: randomUUID(), ...request });
      if (this.closedEarly.delete(opened.profile_session_id)) release();
      else this.sessions.set(opened.profile_session_id, { core, release });
      return opened;
    } catch (error) {
      release();
      throw error;
    }
  }

  async act(sessionId: string, act: ProfileAct): Promise<Record<string, unknown>> {
    return this.send(this.coreOf(sessionId), { type: 'profile_act', id: randomUUID(), profile_session_id: sessionId, act });
  }

  async close(sessionId: string): ReturnType<ProfileSessions['close']> {
    return this.send(this.coreOf(sessionId), { type: 'profile_close', id: randomUUID(), profile_session_id: sessionId });
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.close(id)));
  }

  closed(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return void this.closedEarly.add(sessionId);
    this.sessions.delete(sessionId);
    session.release();
  }

  private coreOf(sessionId: string): CoreClient {
    const session = this.sessions.get(sessionId);
    if (session === undefined) throw noProfileSession(sessionId);
    return session.core;
  }

  private async send<T>(core: CoreClient, request: Parameters<CoreClient['run']>[0]): Promise<T> {
    try {
      return (await core.run(request)).value as T;
    } finally {
      core.release(request.id);
    }
  }
}

/** HTTP와 MCP가 함께 쓰는 서비스 계층이다. */
export class App {
  readonly dataDir: string;
  readonly store: Store;
  readonly runner: JobRunner;
  readonly profiles: ConsoleProfiles;
  /** 워커 → 그 워커의 코어. 하이브 앱 API를 안 쓰면 `''` 하나다. */
  private readonly cores = new Map<string, CoreClient>();
  private readonly newCore: (worker: string) => CoreClient;
  private readonly loginKeys: LoginKeyProvider;
  private readonly hive: HiveCore | undefined;
  /** 잠깐 묵혀 쓰는 워커 목록 — 수집마다 부르면 앱 API의 분당 상한을 먹는다. */
  private workers: { at: number; list: Promise<HiveWorker[]> } | undefined;

  constructor(options: AppOptions = {}) {
    const env = options.env ?? process.env;
    this.dataDir = options.dataDir ?? resolveDataDir(env);
    applyDataDirEnv(env, this.dataDir);
    this.store = new Store(join(this.dataDir, DATA_LAYOUT.db));
    this.loginKeys = options.loginKeys ?? new HiveLoginKeys(this.dataDir, createHiveKeysTransport(env, options.log), Date.now, options.notify ?? createNotifier(env, options.log));
    this.hive = options.hive ?? (options.coreEntry === undefined ? undefined : createHiveCore(env, options.log));
    const resolver = new PrefixedEnvSecretResolver(env);
    const log = options.log ?? ((m: string) => console.error(m));
    const client = (transport: CoreTransport): CoreClient => {
      const core: CoreClient = new CoreClient({
        transport,
        hello: () => ({
          allowPrivateNetwork: /^(1|true)$/i.test(env.AUTOCAST_CRAWLER_ALLOW_PRIVATE_NETWORK?.trim() ?? ''),
          outbound: { pauses: readIfAny(env.AUTOCAST_OUTBOUND_PAUSES_FILE), hosts: readIfAny(env.AUTOCAST_OUTBOUND_HOSTS_FILE) },
        }),
        answer: (request) => this.answer(request, resolver),
        loginFailed: (fingerprint) => this.loginKeys.reportFailure(fingerprint),
        paused: (event) => {
          keepPause(env.AUTOCAST_OUTBOUND_PAUSES_FILE, event);
          for (const other of this.cores.values()) if (other !== core) other.tell(event);
        },
        profileClosed: (sessionId) => this.profiles.closed(sessionId),
      });
      return core;
    };
    if (this.hive !== undefined) {
      const hive = this.hive;
      this.newCore = (worker) => client(hive.transport(worker));
    } else {
      const transport =
        options.coreEntry === undefined
          ? inProcessCore({
              dataDir: this.dataDir,
              env,
              log,
              ...(options.execute === undefined ? {} : { execute: options.execute }),
              ...(options.launcher === undefined ? {} : { launcher: options.launcher }),
              ...(options.profileIsSafe === undefined ? {} : { profileIsSafe: options.profileIsSafe }),
              ...(options.profileIdleMs === undefined ? {} : { profileIdleMs: options.profileIdleMs }),
            })
          : childProcessCore({ entry: options.coreEntry, dataDir: this.dataDir, env });
      this.newCore = () => client(transport);
    }
    this.runner = new JobRunner({
      store: this.store,
      dataDir: this.dataDir,
      notify: options.notify ?? createNotifier(env, options.log),
      coreFor: (worker) => this.coreFor(worker),
      placeWorker: (worker) => this.placeWorker(worker),
      maxParallel: options.maxParallel ?? parseMaxParallel(env.CRAWLER_MAX_PARALLEL),
      log,
    });
    this.profiles = new ConsoleProfiles((worker, profile) =>
      this.runner.place(worker, (placed) => ({ core: this.coreFor(placed), release: this.runner.acquireProfile(placed, profile) })),
    );
  }

  private coreFor(worker: string): CoreClient {
    let core = this.cores.get(worker);
    if (core === undefined) this.cores.set(worker, (core = this.newCore(worker)));
    return core;
  }

  /**
   * 일이 돌 워커를 정한다 — `worker`(id나 이름) → 하이브에 정해 둔 이 앱의 기본 워커 → 메인.
   * 🔴 하이브 앱 API가 없으면 이 PC뿐이라, `worker`를 고른 일은 던진다(몰래 이 PC에서 돌지 않는다).
   */
  private placeWorker(worker: string | undefined): string | Promise<string> {
    if (this.hive === undefined) {
      if (worker !== undefined) throw new Error(`워커 ${worker}에서 돌릴 하이브 앱 API가 없다(HIVE_APP_API) — 하이브 앱으로 띄워야 PC를 고를 수 있다`);
      return '';
    }
    return this.hiveWorkers().then((list) => {
      // 목록에 없는 값은 그대로 넘긴다 — 하이브가 까닭을 낸다.
      if (worker !== undefined) return (list.find((w) => w.id === worker) ?? list.find((w) => w.name === worker))?.id ?? worker;
      const chosen = list.find((w) => w.default) ?? list.find((w) => w.main);
      if (chosen === undefined) throw new Error('하이브의 워커 목록에 메인 워커가 없다');
      return chosen.id;
    });
  }

  private hiveWorkers(): Promise<HiveWorker[]> {
    if (this.workers === undefined || Date.now() - this.workers.at > WORKERS_CACHE_MS) {
      const list = this.hive!.listWorkers().catch((error: unknown) => {
        this.workers = undefined;
        throw new Error(`워커 목록을 못 받았다: ${error instanceof Error ? error.message : String(error)}`);
      });
      this.workers = { at: Date.now(), list };
    }
    return this.workers.list;
  }

  /** 코어의 `ask`에 답한다. 🔴 값은 돌려줄 뿐 어디에도 남기지 않는다. */
  private async answer(request: AskRequest, resolver: SecretResolver): Promise<unknown> {
    switch (request.kind) {
      case 'login':
        return this.loginKeys.credentials(request.keys, { host: request.host, title: request.title });
      case 'api':
        return (await this.loginKeys.secrets?.(request.names, { host: request.host, title: request.title })) ?? { status: 'missing', missing: request.names };
      case 'secret':
        return resolver.resolve(request.name, request.target);
    }
  }

  /** 설정을 검사해 이름으로 저장한다. 모양이 틀리면 {@link InputError}. */
  saveConfig(name: string, config: unknown): number {
    if (!/^[\w.-]{1,64}$/.test(name)) throw new InputError('설정 이름은 영문·숫자·_.- 1~64자여야 한다');
    const parsed = webCrawlerConfigRequestSchema.safeParse(withDefaults(config));
    if (!parsed.success) throw new InputError(`설정이 맞지 않다: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    return this.store.saveConfig(name, parsed.data);
  }

  private parse(config: unknown): WebCrawlerConfig {
    const parsed = webCrawlerConfigRequestSchema.safeParse(withDefaults(config));
    if (!parsed.success) throw new InputError(`설정이 맞지 않다: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    return parsed.data as WebCrawlerConfig;
  }

  /**
   * 🔴 저장된 설정으로 수집한다(`crawl_saved`) — 설정 이름 + 주소 인자(`args`)·검색어(`query`, 주소 템플릿의 `${query}`)로 작업을 낸다. 작업 id를 바로 돌려준다.
   * 기본은 결과를 남기지 않는다(휘발). `save`를 켜거나 설정의 `saveResult`가 켜져 있으면 남기고 `resultRetentionDays`를 따른다.
   * `notify: false`면 끝·실패를 알리지 않는다(부른 쪽이 결과를 기다릴 때). 안 주면 알린다.
   */
  startSaved(input: { configName: string; args?: Record<string, unknown>; query?: string; save?: boolean; retentionDays?: number; maxPages?: number; notify?: boolean }): JobView {
    assertNotify(input.notify);
    const stored = this.store.getConfig(input.configName);
    if (stored === undefined) throw new InputError(`저장된 설정이 없다: ${input.configName}`, 'not_found');
    const args = { ...input.args, ...(input.query === undefined ? {} : { query: input.query }) };
    return toView(
      this.runner.submit({
        config: this.parse(stored),
        args,
        configName: input.configName,
        ...(input.save === undefined ? {} : { save: input.save }),
        ...(input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays }),
        ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
        ...(input.notify === undefined ? {} : { notify: input.notify }),
      }),
    );
  }

  /**
   * 🔴 일회용 수집 — 저장하지 않은 설정 본문(`config`)으로 정식 수집을 한 번 돈다. 작업 경로·상한·결과 휘발은 {@link startSaved}와 같고 설정 저장소에는 아무것도 남기지 않는다.
   * 상한이 걸리는 시험 수집({@link tryCrawl})과 다르다. 본문 검증은 시험·저장과 같다. 설정의 `saveResult`가 켜져 있어도 남기지 않는다(남기려면 저장해 `collect_save`).
   */
  startOneOff(input: { config: unknown; args?: Record<string, unknown>; query?: string; maxPages?: number; notify?: boolean }): JobView {
    assertNotify(input.notify);
    const args = { ...input.args, ...(input.query === undefined ? {} : { query: input.query }) };
    return toView(
      this.runner.submit({
        config: this.parse(input.config),
        args,
        save: false,
        ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
        ...(input.notify === undefined ? {} : { notify: input.notify }),
      }),
    );
  }

  /**
   * 🔴 저장 전 시험 수집(`crawl_try`) — 설정 본문으로 지금 돌려 결과를 바로 돌려준다. 아무것도 저장하지 않고 상한이 걸린다(첫 몇 쪽·50행·60초).
   * 저장된 설정으로 수집하는 {@link startSaved}와 다른 동작이다.
   * 🔴 수집 작업과 **같은 성공 판정**({@link judgeResults})을 태운다 — 0행·칸 전부 빔·값 꼴·`quality`를 어기면 {@link CrawlFailure}(`structure_changed`)다.
   * 결과는 작게 낸다 — 행 수 + 앞 {@link HEAD_ROWS}행(칸당 120자).
   */
  async tryCrawl(input: { config: unknown; args?: Record<string, unknown> }): Promise<TryResult> {
    const config = this.parse(input.config);
    const { preview, raw } = await this.preview(config, input.args);
    const problems = judgeResults(raw, config.collectionConfigs, config.shapeCheck ?? true);
    if (problems.length > 0) {
      const observations: NavigationObservation[] = preview.collections.flatMap((c) => (c.requestedUrl === undefined || c.finalUrl === undefined ? [] : [{ dataKey: c.dataKey, requestedUrl: c.requestedUrl, finalUrl: c.finalUrl, statusCode: c.statusCode ?? null, ...(c.pageText === undefined ? {} : { pageText: c.pageText }) }]));
      const error = new ShapeMismatchError(problems);
      throw new CrawlFailure(error.message, classifyFailure(error, observations));
    }
    return {
      title: preview.title,
      url: preview.url,
      elapsedMs: preview.elapsedMs,
      rows_total: preview.totalRowCount,
      collections: preview.collections.map((c) => ({
        dataKey: c.dataKey,
        dataName: c.dataName,
        rowCount: c.rowCount,
        headers: c.headers as unknown[],
        head: c.data.slice(0, HEAD_ROWS).map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, clipCell(v)]))),
      })),
      // 견본 행에서 뽑은 값 꼴 — 설정의 collectionConfigs[].valueShapes에 넣어 저장하면 수집마다 대조한다.
      suggestedValueShapes: Object.fromEntries(preview.collections.map((c) => [c.dataKey, inferValueShapesFromTable(c.data)])),
    };
  }

  /** 시험 수집을 설정의 워커의 코어에 맡기고 결과 파일을 받는다. */
  private async preview(config: WebCrawlerConfig, args: Record<string, unknown> | undefined): Promise<{ preview: PreviewResult; raw: CollectionResult[] }> {
    const id = randomUUID();
    const resultFile = join(this.dataDir, DATA_LAYOUT.tmp, `${id}.result.json`);
    let core: CoreClient | undefined;
    try {
      core = await this.runner.place(config.worker, (worker) => this.coreFor(worker));
      await core.run({ type: 'try', id, config, profile: 'try', ...(args === undefined ? {} : { args }) });
      await core.take(id, RESULT_FILE, resultFile);
      return JSON.parse(readFileSync(resultFile, 'utf8')) as { preview: PreviewResult; raw: CollectionResult[] };
    } catch (error) {
      const failure = error instanceof CoreFailure ? error : undefined;
      throw new CrawlFailure(error instanceof Error ? error.message : String(error), failure?.kind ?? classifyFailure(error), failure?.hint);
    } finally {
      core?.release(id);
      rmSync(resultFile, { force: true });
    }
  }

  /**
   * 🔴 사람 브라우저 길 1(`extract_script`) — 저장된 설정의 선택자로, 페이지 안에서 한 번 돌리면 행 전부를 JSON 글로 내는 읽기 전용 스크립트를 만든다.
   * 작업(`job_id`)을 하나 열어 둔다 — 사람 브라우저가 그 페이지에서 script를 평가한 결과를 {@link submitExtraction}에 이 `job_id`로 돌려보낸다.
   */
  extractScript(input: { configId: string; args?: Record<string, unknown> }): { job_id: string; url: string; script: string; expect: { collections: { dataKey: string; columns: string[]; valueShapes: boolean }[]; humanBrowser: boolean; note: string } } {
    const config = this.configFor(input.configId);
    const job = this.runner.openExtraction({ config, configName: input.configId });
    return {
      job_id: job.id,
      url: applyArgsToUrl(config.url, { ...config.args, ...input.args }),
      script: buildExtractionScript(config),
      expect: {
        collections: config.collectionConfigs.map((c) => ({ dataKey: c.dataKey, columns: c.extractionSpecs.map((spec) => spec.dataKey), valueShapes: c.valueShapes !== undefined })),
        humanBrowser: config.humanBrowser === true,
        note: '스크립트는 JSON 글을 돌려준다 — 그 글(또는 파싱한 객체)을 submit_extraction의 rows로 넘긴다. 매크로·페이지네이션은 돌지 않는다.',
      },
    };
  }

  /**
   * 🔴 사람 브라우저 길 2(`submit_extraction`) — 추출 스크립트가 낸 JSON(`rows`)을 받아 서버 수집과 같은 값 꼴 검사·다듬기를 태운다. 휘발만(결과를 남기지 않는다).
   * 0행·값 꼴 어긋남은 실패(`structure_changed`)다. 끝난 작업을 돌려준다(done·failed).
   */
  async submitExtraction(input: { jobId: string; rows: unknown }): Promise<JobView> {
    const job = this.store.getJob(input.jobId);
    if (job === undefined) throw new InputError(`작업이 없다: ${input.jobId}`, 'not_found');
    if (job.state !== 'queued' || job.configName === null) throw new InputError('이미 제출했거나 끝난 작업이다', 'not_found', 'extract_script로 새 작업을 받아 다시 제출한다');
    let payload = input.rows;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload) as unknown;
      } catch {
        throw new InputError('추출 JSON을 읽을 수 없다(JSON 글이 아니다)', 'invalid_config', '스크립트가 돌려준 글을 그대로 rows에 넣는다');
      }
    }
    if (Array.isArray(payload)) {
      // 수집이 하나뿐이면 행 목록만 와도 받는다.
      const config = this.configFor(job.configName);
      if (config.collectionConfigs.length === 1) payload = { collections: { [config.collectionConfigs[0]!.dataKey]: payload } };
    }
    try {
      const done = await this.runner.ingest({ jobId: job.id, config: this.configFor(job.configName), payload });
      return toView(done, this.runner.getVolatile(done.id));
    } catch (error) {
      if (error instanceof HumanBrowserPayloadError) throw new InputError(error.message, 'invalid_config', '스크립트가 돌려준 {"collections":{…}} 꼴을 그대로 넘긴다');
      throw error;
    }
  }

  /** 로그인 프로필 브라우저를 연다. 수집이 그 프로필을 쓰는 중이면 `app_busy`. */
  profileOpen(input: { profile: string; url?: string; headed?: boolean; worker?: string }): ReturnType<ProfileSessions['open']> {
    return this.profiles.open(input);
  }

  /** 열린 프로필 세션에서 한 동작을 한다(click·type·key·goto·read). */
  profileAct(sessionId: string, act: ProfileAct): ReturnType<ProfileSessions['act']> {
    return this.profiles.act(sessionId, act);
  }

  /** 프로필 세션을 닫는다 — 닫아야 로그인이 프로필에 남고 그 프로필의 수집이 이어진다. */
  profileClose(sessionId: string): ReturnType<ProfileSessions['close']> {
    return this.profiles.close(sessionId);
  }

  /** `worker`(비우면 기본 워커)의 로그인 프로필 이름과 크기(MB)만 낸다 — 내용은 보이지 않는다. */
  async listProfiles(worker?: string): Promise<{ profile: string; size_mb: number }[]> {
    const core = await this.runner.place(worker, (placed) => this.coreFor(placed));
    const id = randomUUID();
    try {
      return (await core.run({ type: 'profile_list', id })).value as { profile: string; size_mb: number }[];
    } finally {
      core.release(id);
    }
  }

  /** `worker`(비우면 기본 워커)의 PC 이름. 하이브 밖이면 undefined. */
  async workerName(worker?: string): Promise<string | undefined> {
    if (this.hive === undefined) return undefined;
    const id = await this.placeWorker(worker);
    return (await this.hiveWorkers()).find((w) => w.id === id)?.name;
  }

  /**
   * 고른 PC의 프로필 하나를 지운다. 🔴 되살릴 수 없다 — PC는 이름으로만 받고, 수집·세션과 같은 잠금을 잡지 못하면 기다리지 않고 거절한다.
   * 하이브 밖에서는 이 PC뿐이라 `worker`를 비워 준다.
   */
  async profileDelete(input: { profile: string; worker: string; size_mb: number; warning: string }): Promise<{ profile: string; worker?: string; size_mb: number; deleted: true }> {
    const { profile, worker, size_mb, warning } = input;
    assertProfileName(profile);
    if (warning !== PROFILE_DELETE_WARNING) throw new InputError(`warning에는 「${PROFILE_DELETE_WARNING}」를 그대로 적는다`);
    let chosen: string | undefined;
    if (this.hive === undefined) chosen = worker === '' ? undefined : worker;
    else {
      const list = await this.hiveWorkers();
      const named = list.filter((w) => w.name === worker);
      if (named.length !== 1) throw new InputError(`worker에는 PC 이름을 적는다(비우거나 id로 주지 않는다): ${list.map((w) => w.name).join(', ')}`);
      chosen = named[0]!.id;
    }
    const { core, release } = await this.runner.place(chosen, (placed) => ({ core: this.coreFor(placed), release: this.runner.acquireProfile(placed, profile) }));
    if (release === undefined) throw profileBusy(profile);
    const id = randomUUID();
    try {
      const deleted = (await core.run({ type: 'profile_delete', id, profile, size_mb })).value as { profile: string; size_mb: number };
      return { ...deleted, ...(this.hive === undefined ? {} : { worker }), deleted: true };
    } finally {
      core.release(id);
      release();
    }
  }

  /** 저장된 설정(이름 = `config_id`)을 읽어 검사한다. */
  private configFor(configName: string): WebCrawlerConfig {
    const stored = this.store.getConfig(configName);
    if (stored === undefined) throw new InputError(`저장된 설정이 없다: ${configName}`, 'not_found', 'find_config나 config_get으로 이름을 찾는다');
    return this.parse(stored);
  }

  /** 주소·호스트·낱말로 맞는 저장 설정을 찾는다. 모델을 부르지 않는다. 없으면 빈 목록. */
  findConfigs(query: { url?: string; host?: string; word?: string; terms?: string[] }): ConfigMatch[] {
    const { terms, ...rest } = query;
    const all = this.store.listConfigs();
    if (terms === undefined || terms.length === 0) return findConfigs(all, rest);
    // 낱말이 여럿이면 낱말마다 찾아 설정별로 가장 높은 점수를 남긴다.
    const best = new Map<string, ConfigMatch>();
    for (const term of [...(rest.word === undefined ? [] : [rest.word]), ...terms])
      for (const match of findConfigs(all, { ...rest, word: term })) if ((best.get(match.name)?.score ?? 0) < match.score) best.set(match.name, match);
    return [...best.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  }

  /** 저장된 설정 본문(이름 = `config_id`). 없으면 {@link InputError}. */
  getConfigBody(configId: string): unknown {
    const stored = this.store.getConfig(configId);
    if (stored === undefined) throw new InputError(`저장된 설정이 없다: ${configId}`, 'not_found', 'find_config로 이름을 찾는다');
    return stored;
  }

  /** 끝나지 않은 작업을 취소한다. 작업이 없으면 {@link InputError}, 이미 끝났으면 `false`. */
  cancelJob(id: string): boolean {
    if (this.store.getJob(id) === undefined) throw new InputError(`작업이 없다: ${id}`, 'not_found');
    return this.runner.cancel(id);
  }

  /** 끝난 작업의 결과 전체. 남긴 작업은 파일에서, 휘발 작업은 메모리에서 읽는다. 읽을 수 없으면 `undefined`. */
  readFullResult(id: string): FullResult | undefined {
    const job = this.store.getJob(id);
    if (job === undefined) return undefined;
    if (job.persist) {
      const summary = job.summary === null ? null : (JSON.parse(job.summary) as JobSummary);
      return summary?.file ? (JSON.parse(readFileSync(summary.file, 'utf8')) as FullResult) : undefined;
    }
    return this.runner.getVolatile(id)?.full;
  }

  /** 지난 결과를 정리한다(보존 기간·휘발 시간). 지운 작업 수. */
  sweep(now?: Date): number {
    return this.runner.sweep(now);
  }

  getJob(id: string): JobView | undefined {
    const job = this.store.getJob(id);
    return job === undefined ? undefined : toView(job, this.runner.getVolatile(id));
  }

  listJobs(): JobView[] {
    return this.store.listJobs().map((job) => toView(job, this.runner.getVolatile(job.id)));
  }

  /** 화면의 설정 목록 — 이름·대상 주소·마지막 수집 시각·행 수·마지막 실패 까닭. */
  uiOverview(): UiConfigRow[] {
    return this.store.listConfigs().map((c) => {
      const jobs = this.store.listJobsFor(c.name, 10).map((j) => toView(j, this.runner.getVolatile(j.id)));
      const finished = jobs.find((j) => j.state === 'done' || j.state === 'failed');
      const ok = jobs.find((j) => j.state === 'done');
      return {
        ...c,
        lastRunAt: finished?.finishedAt ?? null,
        lastOkAt: this.store.lastOkAt(c.name),
        rowCount: ok?.summary?.totalRowCount ?? null,
        lastFailure: finished?.state === 'failed' ? { kind: finished.failureKind ?? 'error', message: finished.error ?? '', hint: FAILURE_HINTS[finished.failureKind ?? ''] ?? '' } : null,
        running: jobs.some((j) => j.state === 'queued' || j.state === 'running'),
      };
    });
  }

  /** 「수집 PC」 선택칸의 재료. 하이브가 없거나 목록을 못 받으면 undefined — 화면이 입력칸으로 물러난다. */
  async listWorkers(): Promise<HiveWorker[] | undefined> {
    return this.hive?.listWorkers().catch(() => undefined);
  }

  /** 저장된 설정이 수집할 PC(하이브 워커)를 바꾼다. 빈 값이면 지워 기본 워커로 돌린다. 선택자 등 나머지는 건드리지 않는다. */
  setConfigWorker(name: string, worker: string | null): void {
    const rest = { ...(this.getConfigBody(name) as Record<string, unknown>) };
    delete rest.worker;
    const trimmed = worker?.trim() ?? '';
    this.saveConfig(name, trimmed === '' ? rest : { ...rest, worker: trimmed });
  }

  /** 화면의 설정 하나 — 설정 본문과 최근 성공 결과의 앞 몇 행. */
  uiDetail(name: string): { name: string; config: unknown; lastResult: { jobId: string; finishedAt: string | null; summary: JobSummary } | null } {
    const config = this.getConfigBody(name);
    const ok = this.store
      .listJobsFor(name, 20)
      .map((j) => toView(j, this.runner.getVolatile(j.id)))
      .find((j) => j.state === 'done' && j.summary !== null);
    return { name, config, lastResult: ok?.summary ? { jobId: ok.id, finishedAt: ok.finishedAt, summary: ok.summary } : null };
  }

  async close(): Promise<void> {
    await this.profiles.closeAll();
    await this.runner.idle();
    await Promise.all([...this.cores.values()].map((core) => core.close()));
    this.store.close();
  }
}
