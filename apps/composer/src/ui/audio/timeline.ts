/**
 * 곡을 초 단위 시간표로 편다 — 구간마다 다른 빠르기를 여기서 한 번만 셈한다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { beatsPerBar, sectionBeats, type SongContent } from "../../core/song.js";

export interface Cue {
  trackId: string;
  /** 곡 처음부터 센 시작(초). */
  time: number;
  /** 길이(초). 구간 끝을 넘지 않는다. */
  dur: number;
  pitch: number;
  vel: number;
}

export interface Span {
  id: string;
  start: number;
  end: number;
  secondsPerBeat: number;
}

export interface Timeline {
  /** 시작 시각 순. */
  cues: Cue[];
  spans: Span[];
  duration: number;
  beatsPerBar: number;
}

export function timeline(song: SongContent): Timeline {
  const cues: Cue[] = [];
  const spans: Span[] = [];
  let start = 0;
  for (const section of song.sections) {
    const secondsPerBeat = 60 / (section.bpm ?? song.bpm);
    const beats = sectionBeats(song, section);
    for (const [trackId, notes] of Object.entries(section.notes)) {
      for (const [at, dur, pitch, vel] of notes) {
        if (at < 0 || at >= beats) continue;
        cues.push({ trackId, time: start + at * secondsPerBeat, dur: Math.min(dur, beats - at) * secondsPerBeat, pitch, vel });
      }
    }
    const end = start + beats * secondsPerBeat;
    spans.push({ id: section.id, start, end, secondsPerBeat });
    start = end;
  }
  cues.sort((a, b) => a.time - b.time);
  return { cues, spans, duration: start, beatsPerBar: beatsPerBar(song.meter) };
}

/** `time`(초)부터 처음 시작하는 음표의 자리. */
export function cueIndex(cues: Cue[], time: number): number {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cues[mid]!.time < time - 1e-6) low = mid + 1;
    else high = mid;
  }
  return low;
}
