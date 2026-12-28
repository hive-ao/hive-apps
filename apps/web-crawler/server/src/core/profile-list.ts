/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_LAYOUT } from '../data-dir.js';

/** 폴더 크기(바이트). 읽을 수 없는 것은 건너뛴다. */
function dirSize(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    try {
      total += entry.isDirectory() ? dirSize(path) : entry.isFile() ? statSync(path).size : 0;
    } catch {
      // 사라졌거나 읽을 수 없다.
    }
  }
  return total;
}

/** 데이터 폴더 아래 프로필의 이름과 크기(MB)만 낸다 — 내용은 보이지 않는다. */
export function listProfileDirs(dataDir: string): { profile: string; size_mb: number }[] {
  const root = join(dataDir, DATA_LAYOUT.profiles);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ profile: entry.name, size_mb: Math.round((dirSize(join(root, entry.name)) / 1024 / 1024) * 10) / 10 }))
    .sort((a, b) => a.profile.localeCompare(b.profile));
}
