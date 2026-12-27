/**
 * MIDI(형식 1) 쓰기·읽기. 첫 트랙은 박자·빠르기, 그 뒤는 곡의 트랙 하나씩이다.
 * 읽기는 쓴 것을 확인하는 용도라 SMPTE 시간·SysEx는 다루지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { instrument } from "./instruments.js";
import { sectionBeats, TICKS_PER_BEAT, type Note, type SongContent } from "./song.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const DRUM_CHANNEL = 9;

interface Event {
  tick: number;
  /** 같은 시각에서의 순서 — 끄기가 켜기보다 먼저다. */
  order: number;
  bytes: number[];
}

function varLength(value: number): number[] {
  const bytes = [value & 0x7f];
  for (let v = value >>> 7; v > 0; v >>>= 7) bytes.unshift((v & 0x7f) | 0x80);
  return bytes;
}

const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const meta = (type: number, data: number[] | Uint8Array) => [0xff, type, ...varLength(data.length), ...data];

function chunk(events: Event[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let last = 0;
  for (const e of events) {
    for (const b of varLength(e.tick - last)) body.push(b);
    for (const b of e.bytes) body.push(b);
    last = e.tick;
  }
  body.push(0, ...meta(0x2f, []));
  return [...encoder.encode("MTrk"), ...u32(body.length), ...body];
}

export function writeMidi(song: SongContent): Uint8Array {
  const starts: number[] = [];
  let total = 0;
  for (const section of song.sections) {
    starts.push(total);
    total += sectionBeats(song, section);
  }
  const ticks = (beat: number) => Math.max(0, Math.round(beat * TICKS_PER_BEAT));

  const [num, den] = song.meter;
  const conductor: Event[] = [
    { tick: 0, order: 0, bytes: meta(0x03, encoder.encode(song.title)) },
    { tick: 0, order: 0, bytes: meta(0x58, [num, Math.log2(den), 24, 8]) },
  ];
  const tempo = (beat: number, bpm: number) => {
    const us = Math.round(60_000_000 / bpm);
    conductor.push({ tick: ticks(beat), order: 1, bytes: meta(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]) });
  };
  if (!song.sections.length) tempo(0, song.bpm);
  song.sections.forEach((s, i) => tempo(starts[i]!, s.bpm ?? song.bpm));

  let melodic = 0;
  const chunks = [chunk(conductor)];
  for (const track of song.tracks) {
    const inst = instrument(track.instrument)!;
    // 드럼은 채널 10, 나머지는 그 채널을 건너뛰며 돌려 쓴다.
    const slot = inst.drums ? 0 : melodic++ % 15;
    const channel = inst.drums ? DRUM_CHANNEL : slot < DRUM_CHANNEL ? slot : slot + 1;
    const events: Event[] = [
      { tick: 0, order: 0, bytes: meta(0x03, encoder.encode(track.name)) },
      { tick: 0, order: 0, bytes: [0xc0 | channel, inst.program] },
      { tick: 0, order: 0, bytes: [0xb0 | channel, 7, Math.round(track.volume * 127)] },
    ];
    song.sections.forEach((section, i) => {
      for (const [start, dur, pitch, vel] of section.notes[track.id] ?? []) {
        const on = ticks(starts[i]! + start);
        const off = Math.max(on + 1, ticks(starts[i]! + start + dur));
        events.push({ tick: on, order: 2, bytes: [0x90 | channel, pitch, vel] });
        events.push({ tick: off, order: 1, bytes: [0x80 | channel, pitch, 0] });
      }
    });
    chunks.push(chunk(events));
  }

  const header = [...encoder.encode("MThd"), ...u32(6), 0, 1, 0, chunks.length, TICKS_PER_BEAT >> 8, TICKS_PER_BEAT & 0xff];
  return Uint8Array.from(header.concat(...chunks));
}

export interface MidiFile {
  format: number;
  tempos: { beat: number; bpm: number }[];
  meter?: [number, number];
  tracks: { name: string; channel: number; program: number; notes: Note[] }[];
}

export function readMidi(data: Uint8Array): MidiFile {
  let at = 0;
  const byte = () => data[at++]!;
  const uint = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + byte();
    return v;
  };
  const tag = () => decoder.decode(data.subarray(at, (at += 4)));
  const variable = () => {
    let v = 0;
    let b: number;
    do {
      b = byte();
      v = v * 128 + (b & 0x7f);
    } while (b & 0x80);
    return v;
  };

  if (tag() !== "MThd") throw new Error("MIDI 파일이 아니다");
  uint(4);
  const format = uint(2);
  const count = uint(2);
  const ppq = uint(2);
  const file: MidiFile = { format, tempos: [], tracks: [] };

  for (let t = 0; t < count; t++) {
    if (tag() !== "MTrk") throw new Error("MIDI 트랙이 깨졌다");
    const length = uint(4);
    const end = at + length;
    const track = { name: "", channel: -1, program: 0, notes: [] as Note[] };
    const open = new Map<number, { start: number; vel: number }>();
    let tick = 0;
    let status = 0;
    while (at < end) {
      tick += variable();
      if (data[at]! & 0x80) status = byte();
      if (status === 0xff) {
        const type = byte();
        const size = variable();
        const body = data.subarray(at, at + size);
        at += size;
        if (type === 0x03) track.name = decoder.decode(body);
        if (type === 0x51) file.tempos.push({ beat: tick / ppq, bpm: 60_000_000 / ((body[0]! << 16) | (body[1]! << 8) | body[2]!) });
        if (type === 0x58) file.meter = [body[0]!, 2 ** body[1]!];
        continue;
      }
      const kind = status & 0xf0;
      const first = byte();
      const second = kind === 0xc0 || kind === 0xd0 ? 0 : byte();
      if (kind === 0xc0) track.program = first;
      if (kind !== 0x90 && kind !== 0x80) continue;
      track.channel = status & 0x0f;
      if (kind === 0x90 && second > 0) open.set(first, { start: tick, vel: second });
      else {
        const note = open.get(first);
        if (!note) continue;
        open.delete(first);
        track.notes.push([note.start / ppq, (tick - note.start) / ppq, first, note.vel]);
      }
    }
    if (t > 0) {
      track.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      file.tracks.push(track);
    }
  }
  return file;
}
