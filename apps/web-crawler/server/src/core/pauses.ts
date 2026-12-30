/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-30
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { OutboundPauseStore, type OutboundPauseReason } from '@autocast/crawler-kit';

/** 멈춘 사이트를 파일에 합친다 — 호스트마다 더 늦은 시각을 남긴다. 외부 접속 관문은 이 파일이 바뀌면 다시 읽는다. */
export function keepPause(file: string | undefined, event: { host: string; until: number; reason: string; detail?: string }): void {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const store = new OutboundPauseStore(file);
  if ((store.read()[event.host]?.until ?? 0) >= event.until) return;
  store.set(event.host, { until: event.until, reason: event.reason as OutboundPauseReason, ...(event.detail === undefined ? {} : { detail: event.detail }) });
}
