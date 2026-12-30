/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-08
 */

import { pastRateLimit, RATE_WAIT_MAX_MS } from './hive-core.js';

/** 알림 한 건이다 — 하이브 앱 API `POST {HIVE_APP_API}/v1/notify` 본문과 같다. */
export interface Notification {
  title: string;
  body: string;
  level: 'info' | 'error';
}

export type Notifier = (notification: Notification) => Promise<void>;

/**
 * 하이브 앱 API로 알림을 보내는 함수를 만든다. `HIVE_APP_API`가 없으면(하이브 밖) 아무것도 하지 않는다.
 * 🔴 알림 실패는 수집에 영향을 주지 않는다 — 로그만 남긴다. 429면 뒤에서 기다려 다시 보내고 부른 쪽은 붙잡지 않는다.
 */
export function createNotifier(env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = (m) => console.error(m), rateWaitMs: number = RATE_WAIT_MAX_MS): Notifier {
  const api = env.HIVE_APP_API?.trim();
  if (!api) return async () => undefined;
  const url = `${api.replace(/\/+$/, '')}/v1/notify`;
  const token = env.HIVE_APP_TOKEN?.trim();
  return (notification) =>
    new Promise<void>((release) => {
      const post = (): Promise<Response> =>
        fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(notification),
          signal: AbortSignal.timeout(5_000),
        });
      void pastRateLimit(post, { maxWaitMs: rateWaitMs, onWait: release })
        .then((response) => {
          if (!response.ok) log(`알림 실패: HTTP ${response.status}`);
        })
        .catch((error: unknown) => log(`알림 실패: ${error instanceof Error ? error.message : String(error)}`))
        .finally(release);
    });
}
