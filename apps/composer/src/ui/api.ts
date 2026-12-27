/**
 * 곡 API — 상대 경로만 쓴다(하이브가 `/apps/composer/` 접두를 떼고 넘긴다).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { CheckResult } from "../core/check.js";
import type { Song } from "../core/song.js";
import type { SongSummary, VersionInfo } from "../core/store.js";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`./ui/songs${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? "처리하지 못했다");
  return data;
}

export const api = {
  list: () => call<{ songs: SongSummary[] }>("").then((r) => r.songs),
  read: (id: string) => call<{ song: Song; check: CheckResult }>(`/${id}`),
  versions: (id: string) => call<{ versions: VersionInfo[] }>(`/${id}/versions`).then((r) => r.versions),
  update: (id: string, body: Record<string, unknown>) => call<{ version: number }>(`/${id}/update`, "POST", body),
  section: (id: string, sectionId: string, body: Record<string, unknown>) => call<{ version: number }>(`/${id}/sections/${sectionId}`, "POST", body),
  revert: (id: string, body: { base_version: number; version: number }) => call<{ version: number }>(`/${id}/revert`, "POST", body),
  remove: (id: string) => call<unknown>(`/${id}`, "DELETE"),
  midiUrl: (id: string) => `./ui/songs/${id}/midi`,
};
