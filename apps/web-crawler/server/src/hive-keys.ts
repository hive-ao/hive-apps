/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-09
 */
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LoginCredentials, LoginKeyNames, LoginKeyProvider, SecretValues } from '@autocast/web-crawler';
import { KEY_READ_FAILED } from './failure.js';
import { pastRateLimit, RATE_WAIT_MAX_MS } from './hive-core.js';
import type { Notifier } from './notify.js';

/** 하이브 앱 API의 키 읽기 응답이다. 값은 이 앱 범위(`app:web-crawler`)의 키만 온다. */
export interface KeysReadResult {
  values: Record<string, string>;
  missing: string[];
  /** 키는 있지만 이 호스트에는 내주지 않는 이름이다. `missing`과 겹치지 않는다. 옛 하이브의 답에는 없다. */
  denied?: string[];
}

/** 키 읽기·청하기를 하는 쪽이다. 시험이 바꿔 끼운다. */
export interface HiveKeysTransport {
  /**
   * `host`는 값을 보낼 페이지의 호스트다 — 하이브는 `LOGIN_`·`API_` 키를 허용 호스트에만 내준다.
   * 🔴 못 읽으면 던진다 — 「키 없음」(`missing`)은 하이브가 그렇게 답했을 때만이다.
   */
  read(names: string[], host: string): Promise<KeysReadResult>;
  /** 사람에게 키를 넣어 달라고 청한다. 🔴 값을 싣지도 받지도 않는다. */
  request(names: string[], reason: string): Promise<void>;
}

/** 같은 키 묶음을 사람에게 다시 청하기까지 기다리는 시간이다(예약 수집이 알림을 쏟지 않게). */
export const KEY_REQUEST_COOLDOWN_MS = 60 * 60 * 1000;

/** 실패한 키 표식 파일의 이름이다 — 데이터 폴더 바로 아래. */
export const LOGIN_FAILURES_FILE = 'login-failures.json';

/**
 * 키 읽기·청하기가 실패한 까닭이다 — 값은 담지 않는다.
 * 🔴 상태 숫자를 넣지 않는다 — 수집 실패 글에 실리면 실패 가르기가 사이트의 차단·로그인 요구로 읽는다.
 */
function httpReason(status: number): string {
  if (status === 401) return '인증 거절(HIVE_APP_TOKEN 확인)';
  if (status === 403) return '설명 파일 keys에 없는 이름';
  if (status === 429) return '요청이 너무 잦음';
  if (status === 404) return '없는 하이브 앱 API 경로';
  return '하이브 앱 API 오류';
}

/** 하이브가 `HIVE_APP_API`를 줄 때 그 `keys.read`·`keys.request`로 통신하는 구현이다. 429면 `rateWaitMs`까지 기다려 다시 부른다. */
export function createHiveKeysTransport(env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = (m) => console.error(m), rateWaitMs: number = RATE_WAIT_MAX_MS): HiveKeysTransport | undefined {
  const api = env.HIVE_APP_API?.trim();
  if (!api) return undefined;
  const base = api.replace(/\/+$/, '');
  const token = env.HIVE_APP_TOKEN?.trim();
  /** 실패는 {@link httpReason} 같은 정해 둔 글로만 던진다. */
  const post = async (path: string, body: unknown, onWait?: () => void): Promise<Record<string, unknown>> => {
    let response: Response;
    try {
      response = await pastRateLimit(
        () =>
          fetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5_000),
          }),
        { maxWaitMs: rateWaitMs, ...(onWait === undefined ? {} : { onWait }) },
      );
    } catch (error) {
      log(`하이브 앱 API 연결 실패: ${error instanceof Error ? error.message : String(error)}`);
      throw new Error('하이브가 답하지 않음');
    }
    if (!response.ok) {
      log(`하이브 앱 API 거절: HTTP ${response.status}`);
      throw new Error(httpReason(response.status));
    }
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      // 🔴 해석 오류 글에는 본문 조각(키 값)이 실릴 수 있다.
      throw new Error('하이브의 답을 읽지 못함');
    }
  };
  return {
    async read(names, host) {
      let body: Record<string, unknown>;
      try {
        body = await post('/v1/keys.read', { names, host });
      } catch (error) {
        const failure = `${KEY_READ_FAILED} — ${(error as Error).message}`;
        log(failure);
        throw new Error(failure);
      }
      const values = (body.values ?? {}) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const name of names) if (typeof values[name] === 'string' && values[name] !== '') out[name] = values[name] as string;
      const refused: unknown[] = Array.isArray(body.denied) ? body.denied : [];
      const denied = names.filter((name) => out[name] === undefined && refused.includes(name));
      return { values: out, missing: names.filter((name) => out[name] === undefined && !denied.includes(name)), denied };
    },
    request(names, reason) {
      // 429를 기다리는 청하기는 뒤에서 마저 보낸다 — 수집을 붙잡지 않는다.
      return new Promise<void>((release) => {
        void post('/v1/keys.request', { names, reason }, release)
          .catch((error: unknown) => log(`키 청하기 실패: ${(error as Error).message}`))
          .finally(release);
      });
    },
  };
}

interface FailureFile {
  secret: string;
  failed: string[];
}

/**
 * 로그인 키 공급자다 — 하이브 키 관리(앱 범위 키)에서 읽고, 없으면 사람에게 청하고, 호스트가 허용되지 않았으면 알리고, 실패한 키는 값이 바뀔 때까지 다시 내주지 않는다.
 *
 * 🔴 키 값은 메모리에만 있다. 실패 기억은 값이 아니라 HMAC 표식(데이터 폴더의 `login-failures.json`, 비밀 조각 포함, 0600)만 남긴다.
 * 로그·오류·결과에는 키 이름만 적는다.
 */
export class HiveLoginKeys implements LoginKeyProvider {
  private readonly file: string;
  private state: FailureFile | undefined;
  private readonly requestedAt = new Map<string, number>();
  private readonly deniedNotifiedAt = new Map<string, number>();

  constructor(
    dataDir: string,
    private readonly transport: HiveKeysTransport | undefined,
    private readonly now: () => number = Date.now,
    private readonly notify: Notifier = async () => undefined,
  ) {
    this.file = join(dataDir, LOGIN_FAILURES_FILE);
  }

  async credentials(keys: LoginKeyNames, context: { host: string; title: string }): Promise<LoginCredentials> {
    const names = [keys.usernameKey, keys.passwordKey];
    // 하이브 밖이면 읽을 곳이 없다 — 키가 없는 것과 같다(청할 곳도 없다).
    if (this.transport === undefined) return { status: 'missing', missing: names };
    const { values, unavailable } = await this.readFor(names, context.host, `웹수집기 「${context.title}」이(가) ${context.host}에 로그인하려면 이 키가 필요합니다`);
    if (unavailable.length > 0) return { status: 'missing', missing: unavailable };
    const username = values[keys.usernameKey]!;
    const password = values[keys.passwordKey]!;
    const fingerprint = this.fingerprint(keys, username, password);
    if (this.load().failed.includes(fingerprint)) return { status: 'rejected' };
    return { status: 'ok', username, password, fingerprint };
  }

  /** 요청 머리의 `{{key:이름}}` 값이다 — 없으면 사람에게 청하고, 거절되면 알린다(한 시간에 한 번). */
  async secrets(names: string[], context: { host: string; title: string }): Promise<SecretValues> {
    // 🔴 `API_` 키만 머리로 나간다 — 로그인 키 등은 어느 호스트로도 내주지 않는다.
    const denied = names.filter((n) => !/^API_[A-Za-z0-9_]+$/.test(n));
    if (denied.length > 0) return { status: 'missing', missing: denied };
    if (this.transport === undefined) return { status: 'missing', missing: names };
    const { values, unavailable } = await this.readFor(names, context.host, `웹수집기 「${context.title}」이(가) ${context.host}에 요청을 보내려면 이 키가 필요합니다`);
    if (unavailable.length > 0) return { status: 'missing', missing: unavailable };
    return { status: 'ok', values };
  }

  reportFailure(fingerprint: string): void {
    const state = this.load();
    if (state.failed.includes(fingerprint)) return;
    state.failed.push(fingerprint);
    this.save(state);
  }

  /**
   * 키를 읽고, 없는 것은 청하고 거절된 것은 알린다.
   * 본체에는 「거절」이 없어 둘 다 `unavailable`로 돌려준다.
   */
  private async readFor(names: string[], host: string, reason: string): Promise<{ values: Record<string, string>; unavailable: string[] }> {
    const { values, missing, denied = [] } = await this.transport!.read(names, host);
    for (const name of denied) await this.notifyDeniedOnce(name, host);
    if (missing.length > 0) await this.requestOnce(missing, reason);
    return { values, unavailable: names.filter((name) => missing.includes(name) || denied.includes(name)) };
  }

  private async notifyDeniedOnce(name: string, host: string): Promise<void> {
    const id = `${name}\0${host}`;
    const last = this.deniedNotifiedAt.get(id);
    if (last !== undefined && this.now() - last < KEY_REQUEST_COOLDOWN_MS) return;
    this.deniedNotifiedAt.set(id, this.now());
    await this.notify({
      title: '웹수집기 키 허용 필요',
      body: `키 ${name}을(를) ${host}에 쓰도록 허용해야 한다 — \`hivectl key hosts ${name} --app web-crawler --add ${host}\``,
      level: 'error',
    });
  }

  private async requestOnce(missing: string[], reason: string): Promise<void> {
    const id = [...missing].sort().join(',');
    const last = this.requestedAt.get(id);
    if (last !== undefined && this.now() - last < KEY_REQUEST_COOLDOWN_MS) return;
    this.requestedAt.set(id, this.now());
    await this.transport?.request(missing, reason);
  }

  private fingerprint(keys: LoginKeyNames, username: string, password: string): string {
    return createHmac('sha256', this.load().secret).update(`${keys.usernameKey}\0${username}\0${keys.passwordKey}\0${password}`).digest('hex').slice(0, 32);
  }

  private load(): FailureFile {
    if (this.state !== undefined) return this.state;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FailureFile>;
      if (typeof parsed.secret === 'string' && Array.isArray(parsed.failed)) return (this.state = { secret: parsed.secret, failed: parsed.failed.filter((v): v is string => typeof v === 'string') });
    } catch {
      // 없거나 깨졌다 — 새로 만든다.
    }
    this.state = { secret: randomBytes(32).toString('hex'), failed: [] };
    this.save(this.state);
    return this.state;
  }

  private save(state: FailureFile): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(state), { mode: 0o600 });
    if (existsSync(this.file)) chmodSync(this.file, 0o600);
  }
}
