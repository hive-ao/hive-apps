/**
 * 곡 형식과 형식 검증. 음악으로 옳은지는 check.ts가 본다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { BadInput } from "./errors.js";
import { instrument, INSTRUMENTS, pitchName } from "./instruments.js";

/** [구간 처음부터 센 시작, 길이, MIDI 높이, 세기] — 시작·길이의 단위는 박(4분음표=1). */
export type Note = [start: number, dur: number, pitch: number, vel: number];

export interface Key {
  tonic: string;
  mode: "major" | "minor";
}

export const ROLES = ["melody", "chords", "bass", "drums", "pad"] as const;
export type Role = (typeof ROLES)[number];

export interface Track {
  id: string;
  name: string;
  role: Role;
  instrument: string;
  volume: number;
  muted: boolean;
}

export interface Section {
  id: string;
  name: string;
  bars: number;
  /** 비우면 곡의 값. */
  bpm?: number;
  key?: Key;
  /** 일부러 쓴 조 밖 음이름(0~11, C=0). */
  borrowed?: number[];
  /** 트랙 id → 음표. */
  notes: Record<string, Note[]>;
}

export interface SongContent {
  title: string;
  bpm: number;
  meter: [number, number];
  key: Key;
  lyrics?: string;
  tracks: Track[];
  sections: Section[];
}

export interface Song extends SongContent {
  id: string;
  version: number;
}

/** 음표 시각의 가장 작은 눈금(MIDI 4분음표당 틱). */
export const TICKS_PER_BEAT = 480;

const TONICS: Record<string, number> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6,
  G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11,
};

export function tonicClass(tonic: string): number {
  return TONICS[tonic]!;
}

const TONIC_NAMES = ["다", "올림다", "라", "내림마", "마", "바", "올림바", "사", "내림가", "가", "내림나", "나"];

/** 조 이름(「다장조」) — 화면과 검사 글이 같이 쓴다. */
export function keyName(key: Key): string {
  return `${TONIC_NAMES[tonicClass(key.tonic)]}${key.mode === "major" ? "장조" : "단조"}`;
}

/** 한 마디의 길이(박 = 4분음표). */
export function beatsPerBar([num, den]: [number, number]): number {
  return (num * 4) / den;
}

export function sectionBeats(song: SongContent, section: Section): number {
  return section.bars * beatsPerBar(song.meter);
}

export function songSeconds(song: SongContent): number {
  return song.sections.reduce((sum, s) => sum + (sectionBeats(song, s) * 60) / (s.bpm ?? song.bpm), 0);
}

export function object(value: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BadInput(`${where}: 객체여야 한다`);
  const unknown = Object.keys(value).filter((k) => !keys.includes(k));
  if (unknown.length) throw new BadInput(`${where}: 모르는 칸 ${unknown.join(", ")} — 쓸 수 있는 칸은 ${keys.join(", ")}`);
  return value as Record<string, unknown>;
}

export function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new BadInput(`${where}: 배열이어야 한다`);
  return value;
}

export function text(value: unknown, where: string, max = 100): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new BadInput(`${where}: 1~${max}자 글이어야 한다`);
  return value;
}

function int(value: unknown, where: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new BadInput(`${where}: ${min}~${max} 정수여야 한다`);
  }
  return value as number;
}

/** 트랙·구간 id — 객체 키로 쓰므로 `__proto__` 같은 이름이 끼지 않게 글자를 좁힌다. */
export function ident(value: unknown, where: string): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(value) || value === "constructor") {
    throw new BadInput(`${where}: 영문·숫자·_·- 로 된 1~32자 id여야 한다`);
  }
  return value;
}

export function parseBpm(value: unknown, where: string): number {
  if (typeof value !== "number" || !(value >= 40 && value <= 240)) throw new BadInput(`${where}: 40~240이어야 한다`);
  return value;
}

export function parseKey(value: unknown, where: string): Key {
  const o = object(value, where, ["tonic", "mode"]);
  if (typeof o.tonic !== "string" || !Object.hasOwn(TONICS, o.tonic)) throw new BadInput(`${where}.tonic: C, C#, Db … B 가운데 하나여야 한다`);
  if (o.mode !== "major" && o.mode !== "minor") throw new BadInput(`${where}.mode: major나 minor여야 한다`);
  return { tonic: o.tonic, mode: o.mode };
}

export function parseMeter(value: unknown, where: string): [number, number] {
  const m = list(value, where);
  if (m.length !== 2) throw new BadInput(`${where}: [박 수, 음표 단위] 두 칸이어야 한다`);
  const den = m[1];
  if (den !== 2 && den !== 4 && den !== 8) throw new BadInput(`${where}: 음표 단위는 2·4·8이어야 한다`);
  return [int(m[0], `${where}[0]`, 1, 16), den];
}

const DEFAULT_INSTRUMENT: Record<Role, string> = { melody: "piano", chords: "piano", bass: "bass", drums: "drums", pad: "pad" };

export function parseTrack(value: unknown, where: string): Track {
  const o = object(value, where, ["id", "name", "role", "instrument", "volume", "muted"]);
  const id = ident(o.id, `${where}.id`);
  const role = o.role as Role;
  if (!ROLES.includes(role)) throw new BadInput(`${where}.role: ${ROLES.join("·")} 가운데 하나여야 한다`);
  const inst = o.instrument === undefined ? DEFAULT_INSTRUMENT[role] : text(o.instrument, `${where}.instrument`);
  const found = instrument(inst);
  if (!found) throw new BadInput(`${where}.instrument: ${Object.keys(INSTRUMENTS).join("·")} 가운데 하나여야 한다`);
  if ((role === "drums") !== Boolean(found.drums)) throw new BadInput(`${where}: 드럼 악기는 role drums 트랙에만, drums 트랙에는 드럼 악기만 쓴다`);
  const volume = o.volume ?? 0.8;
  if (typeof volume !== "number" || !(volume >= 0 && volume <= 1)) throw new BadInput(`${where}.volume: 0~1이어야 한다`);
  const muted = o.muted ?? false;
  if (typeof muted !== "boolean") throw new BadInput(`${where}.muted: true나 false여야 한다`);
  return { id, name: o.name === undefined ? id : text(o.name, `${where}.name`), role, instrument: inst, volume, muted };
}

/** 음표 배열. 같은 높이가 겹치는 음표는 MIDI에 담을 수 없어 받지 않는다. */
export function parseNotes(value: unknown, where: string): Note[] {
  const rows = list(value, where);
  if (rows.length > 4000) throw new BadInput(`${where}: 한 트랙의 음표는 구간마다 4000개까지다`);
  const notes = rows.map((row, i): Note => {
    const at = `${where}[${i}]`;
    const n = list(row, at);
    if (n.length !== 4 || !n.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new BadInput(`${at}: [시작, 길이, 높이, 세기] 숫자 네 개여야 한다`);
    }
    const [start, dur, pitch, vel] = n as Note;
    if (Math.abs(start) > 10000) throw new BadInput(`${at}: 시작이 너무 크다`);
    if (!(dur >= 0.01 && dur <= 10000)) throw new BadInput(`${at}: 길이는 0.01박 이상이어야 한다`);
    return [start, dur, int(pitch, `${at} 높이`, 0, 127), int(vel, `${at} 세기`, 1, 127)];
  });

  const ends = new Map<number, number>();
  for (const [start, dur, pitch] of [...notes].sort((a, b) => a[0] - b[0])) {
    const tick = Math.round(start * TICKS_PER_BEAT);
    if (tick < (ends.get(pitch) ?? -Infinity)) throw new BadInput(`${where}: ${pitchName(pitch)} 음표가 ${start}박에서 앞 음표와 겹친다`);
    ends.set(pitch, Math.round((start + dur) * TICKS_PER_BEAT));
  }
  return notes;
}

export function parseBorrowed(value: unknown, where: string): number[] {
  return list(value, where).map((v, i) => int(v, `${where}[${i}]`, 0, 11));
}

export function parseBars(value: unknown, where: string): number {
  return int(value, where, 1, 256);
}

export function parseSection(value: unknown, where: string): Section {
  const o = object(value, where, ["id", "name", "bars", "bpm", "key", "borrowed", "notes"]);
  const id = ident(o.id, `${where}.id`);
  const raw = o.notes === undefined ? {} : o.notes;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new BadInput(`${where}.notes: 트랙 id → 음표 배열 객체여야 한다`);
  const notes: Record<string, Note[]> = {};
  for (const [track, rows] of Object.entries(raw)) {
    const parsed = parseNotes(rows, `${where}.notes.${track}`);
    if (parsed.length) notes[ident(track, `${where}.notes`)] = parsed;
  }
  return {
    id,
    name: o.name === undefined ? id : text(o.name, `${where}.name`),
    bars: parseBars(o.bars, `${where}.bars`),
    ...(o.bpm === undefined || o.bpm === null ? {} : { bpm: parseBpm(o.bpm, `${where}.bpm`) }),
    ...(o.key === undefined || o.key === null ? {} : { key: parseKey(o.key, `${where}.key`) }),
    ...(o.borrowed === undefined ? {} : { borrowed: parseBorrowed(o.borrowed, `${where}.borrowed`) }),
    notes,
  };
}

function unique(items: { id: string }[], where: string): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) throw new BadInput(`${where}: id ${id}가 두 번 있다`);
    seen.add(id);
  }
}

/** 트랙·구간을 모은 뒤의 앞뒤가 맞는지 본다. */
export function assertConsistent(song: SongContent): void {
  if (song.tracks.length > 16) throw new BadInput("트랙은 16개까지다");
  if (song.sections.length > 64) throw new BadInput("구간은 64개까지다");
  unique(song.tracks, "tracks");
  unique(song.sections, "sections");
  const tracks = new Set(song.tracks.map((t) => t.id));
  for (const s of song.sections) {
    for (const track of Object.keys(s.notes)) {
      if (!tracks.has(track)) throw new BadInput(`구간 ${s.id}: 없는 트랙 ${track}에 음표를 실었다`);
    }
  }
}

export const CONTENT_KEYS = ["title", "bpm", "meter", "key", "lyrics", "tracks", "sections"] as const;

export function parseLyrics(value: unknown): string {
  if (typeof value !== "string" || value.length > 20000) throw new BadInput("lyrics: 20000자 안의 글이어야 한다");
  return value;
}

/** 새 곡의 내용. 제목 말고는 비우면 기본값이다. */
export function parseContent(value: unknown): SongContent {
  const o = object(value, "곡", CONTENT_KEYS);
  const song: SongContent = {
    title: text(o.title, "title", 200),
    bpm: o.bpm === undefined ? 100 : parseBpm(o.bpm, "bpm"),
    meter: o.meter === undefined ? [4, 4] : parseMeter(o.meter, "meter"),
    key: o.key === undefined ? { tonic: "C", mode: "major" } : parseKey(o.key, "key"),
    ...(o.lyrics === undefined ? {} : { lyrics: parseLyrics(o.lyrics) }),
    tracks: list(o.tracks ?? [], "tracks").map((t, i) => parseTrack(t, `tracks[${i}]`)),
    sections: list(o.sections ?? [], "sections").map((s, i) => parseSection(s, `sections[${i}]`)),
  };
  assertConsistent(song);
  return song;
}
