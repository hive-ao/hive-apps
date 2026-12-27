/**
 * 곡 고치기 — 주어진 곡을 바꾸지 않고 새 내용을 돌려준다. 손대지 않은 구간은 그대로 옮긴다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { BadInput } from "./errors.js";
import {
  assertConsistent,
  list,
  object,
  parseBars,
  parseBorrowed,
  parseBpm,
  parseKey,
  parseLyrics,
  parseMeter,
  parseNotes,
  parseSection,
  parseTrack,
  text,
  type Section,
  type SongContent,
} from "./song.js";

export const UPDATE_KEYS = [
  "title",
  "bpm",
  "meter",
  "key",
  "lyrics",
  "add_tracks",
  "update_tracks",
  "remove_tracks",
  "add_sections",
  "remove_sections",
  "section_order",
] as const;

export const SECTION_KEYS = ["name", "bars", "bpm", "key", "borrowed", "notes"] as const;

/** 곡 정보·트랙·구간의 더하기·빼기·순서. 적은 순서대로: 정보 → 트랙 → 구간 → 순서. */
export function updateSong(song: SongContent, patch: unknown): SongContent {
  const p = object(patch, "song_update", UPDATE_KEYS);
  if (Object.keys(p).length === 0) throw new BadInput("song_update: 바꿀 것이 없다");
  const next: SongContent = { ...song, tracks: [...song.tracks], sections: [...song.sections] };
  if (p.title !== undefined) next.title = text(p.title, "title", 200);
  if (p.bpm !== undefined) next.bpm = parseBpm(p.bpm, "bpm");
  if (p.meter !== undefined) next.meter = parseMeter(p.meter, "meter");
  if (p.key !== undefined) next.key = parseKey(p.key, "key");
  if (p.lyrics !== undefined) next.lyrics = parseLyrics(p.lyrics);

  const trackAt = (id: unknown) => {
    const i = next.tracks.findIndex((t) => t.id === id);
    if (i < 0) throw new BadInput(`없는 트랙이다: ${String(id)}`);
    return i;
  };
  for (const [i, value] of list(p.update_tracks ?? [], "update_tracks").entries()) {
    const change = object(value, `update_tracks[${i}]`, ["id", "name", "role", "instrument", "volume", "muted"]);
    const at = trackAt(change.id);
    next.tracks[at] = parseTrack({ ...next.tracks[at], ...change }, `update_tracks[${i}]`);
  }
  for (const id of list(p.remove_tracks ?? [], "remove_tracks")) {
    const [removed] = next.tracks.splice(trackAt(id), 1);
    next.sections = next.sections.map((s) => {
      if (!(removed!.id in s.notes)) return s;
      const { [removed!.id]: _, ...notes } = s.notes;
      return { ...s, notes };
    });
  }
  next.tracks.push(...list(p.add_tracks ?? [], "add_tracks").map((t, i) => parseTrack(t, `add_tracks[${i}]`)));

  const sectionAt = (id: unknown) => {
    const i = next.sections.findIndex((s) => s.id === id);
    if (i < 0) throw new BadInput(`없는 구간이다: ${String(id)}`);
    return i;
  };
  for (const id of list(p.remove_sections ?? [], "remove_sections")) next.sections.splice(sectionAt(id), 1);
  next.sections.push(...list(p.add_sections ?? [], "add_sections").map((s, i) => parseSection(s, `add_sections[${i}]`)));

  if (p.section_order !== undefined) {
    const order = list(p.section_order, "section_order");
    if (order.length !== next.sections.length || new Set(order).size !== order.length) {
      throw new BadInput(`section_order: 구간 id를 빠짐없이 한 번씩 적는다 — ${next.sections.map((s) => s.id).join(", ")}`);
    }
    next.sections = order.map((id) => next.sections[sectionAt(id)]!);
  }
  assertConsistent(next);
  return next;
}

/** 구간 하나의 음표·길이·빠르기·조. notes에 실은 트랙만 바꾸고, 빈 배열은 그 트랙의 음표를 지운다. */
export function writeSection(song: SongContent, sectionId: string, patch: unknown): SongContent {
  const at = song.sections.findIndex((s) => s.id === sectionId);
  if (at < 0) throw new BadInput(`없는 구간이다: ${sectionId} — 있는 구간은 ${song.sections.map((s) => s.id).join(", ") || "없음"}`);
  const p = object(patch, "section_write", SECTION_KEYS);
  if (Object.keys(p).length === 0) throw new BadInput("section_write: 바꿀 것이 없다");

  const section: Section = { ...song.sections[at]!, notes: { ...song.sections[at]!.notes } };
  if (p.name !== undefined) section.name = text(p.name, "name");
  if (p.bars !== undefined) section.bars = parseBars(p.bars, "bars");
  // null은 「구간 값을 지우고 곡의 값을 따른다」.
  if (p.bpm === null) delete section.bpm;
  else if (p.bpm !== undefined) section.bpm = parseBpm(p.bpm, "bpm");
  if (p.key === null) delete section.key;
  else if (p.key !== undefined) section.key = parseKey(p.key, "key");
  if (p.borrowed !== undefined) section.borrowed = parseBorrowed(p.borrowed, "borrowed");
  if (p.notes !== undefined) {
    if (typeof p.notes !== "object" || p.notes === null || Array.isArray(p.notes)) throw new BadInput("notes: 트랙 id → 음표 배열 객체여야 한다");
    for (const [track, rows] of Object.entries(p.notes)) {
      if (!song.tracks.some((t) => t.id === track)) throw new BadInput(`없는 트랙이다: ${track}`);
      const notes = parseNotes(rows, `notes.${track}`);
      if (notes.length) section.notes[track] = notes;
      else delete section.notes[track];
    }
  }
  const next = { ...song, sections: song.sections.map((s, i) => (i === at ? section : s)) };
  assertConsistent(next);
  return next;
}
