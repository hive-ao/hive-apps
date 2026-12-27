/**
 * 화면의 순수 계산 — 표기와 음표 고치기. DOM을 모른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { instrument } from "../core/instruments.js";
import { sectionBeats, tonicClass, type Key, type Note, type Section, type SongContent, type Track } from "../core/song.js";

/** 음표를 옮기고 늘이는 눈금(박). */
export const STEP = 0.25;

/** 곡 길이·재생 위치 — 목록과 재생 줄이 같이 쓴다. 곡 길이는 반올림한 초를 넘긴다. */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const TONIC_NAMES = ["다", "올림다", "라", "내림마", "마", "바", "올림바", "사", "내림가", "가", "내림나", "나"];

export function keyName(key: Key): string {
  return `${TONIC_NAMES[tonicClass(key.tonic)]}${key.mode === "major" ? "장조" : "단조"}`;
}

const PITCH_NAMES = ["도", "도♯", "레", "레♯", "미", "파", "파♯", "솔", "솔♯", "라", "라♯", "시"];

export function noteName(track: Track, pitch: number): string {
  const drum = instrument(track.instrument)?.drums?.[pitch];
  return drum ?? `${PITCH_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

/** 피아노 롤의 줄(위에서 아래로 높은 음부터). 화면에 `min`줄이 차게 넓히고, 음역 밖 음표도 보인다. */
export function rowsFor(track: Track, notes: Note[], min: number): number[] {
  const inst = instrument(track.instrument);
  const used = notes.map((n) => n[2]);
  if (inst?.drums) return [...new Set([...Object.keys(inst.drums).map(Number), ...used])].sort((a, b) => b - a);
  const [low, high] = inst?.range ?? [0, 127];
  let bottom = used.length ? Math.max(low, Math.min(...used) - 4) : Math.max(low, 55);
  let top = used.length ? Math.min(high, Math.max(...used) + 4) : Math.min(high, 79);
  while (top - bottom + 1 < min && (top < high || bottom > low)) {
    if (top < high) top++;
    if (top - bottom + 1 < min && bottom > low) bottom--;
  }
  if (used.length) {
    bottom = Math.min(bottom, ...used);
    top = Math.max(top, ...used);
  }
  return Array.from({ length: top - bottom + 1 }, (_, i) => top - i);
}

/** 같은 높이의 음표와 겹치는가 — 겹치면 저장할 수 없다. */
export function overlaps(notes: Note[], index: number, [start, dur, pitch]: Note): boolean {
  return notes.some((n, i) => i !== index && n[2] === pitch && start < n[0] + n[1] - 1e-6 && n[0] < start + dur - 1e-6);
}

/** 시작·길이를 구간 안으로 당긴다. */
export function clampNote([start, dur, pitch, vel]: Note, beats: number): Note {
  const length = Math.min(Math.max(dur, STEP), beats);
  return [Math.min(Math.max(start, 0), beats - length), length, pitch, vel];
}

/** `from`박부터 그 높이에 새 음표가 들어갈 첫 자리. 끝까지 없으면 처음부터 본다. */
export function freeSpot(notes: Note[], pitch: number, from: number, beats: number, dur = 0.5): number | undefined {
  const tries = Math.round(beats / STEP);
  const first = Math.round(from / STEP);
  for (let i = 0; i < tries; i++) {
    const start = ((first + i) % tries) * STEP;
    if (start + dur <= beats + 1e-6 && !overlaps(notes, -1, [start, dur, pitch, 1])) return start;
  }
  return undefined;
}

export function notesOf(section: Section, trackId: string): Note[] {
  return section.notes[trackId] ?? [];
}

/** 구간의 음표를 바꾼 새 곡. */
export function withNotes<T extends SongContent>(song: T, sectionId: string, trackId: string, notes: Note[]): T {
  return { ...song, sections: song.sections.map((s) => (s.id === sectionId ? { ...s, notes: { ...s.notes, [trackId]: notes } } : s)) };
}

export { sectionBeats };
