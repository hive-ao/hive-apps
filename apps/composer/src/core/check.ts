/**
 * 곡 검사 — AI는 소리를 못 들으므로 이것이 귀를 대신한다. 기준은 docs/design-composer.md 「5. 검사」.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { instrument, pitchName } from "./instruments.js";
import { beatsPerBar, keyName, sectionBeats, tonicClass, type Key, type Note, type Section, type SongContent, type Track } from "./song.js";

export type Rule = "overflow" | "range" | "empty" | "scale" | "repeat";

export interface Finding {
  level: "error" | "warning";
  rule: Rule;
  section_id: string;
  track_id?: string;
  /** 구간 안의 마디·박(1부터). */
  bar?: number;
  beat?: number;
  text: string;
}

export interface CheckResult {
  /** 오류가 0이면 통과. */
  passed: boolean;
  errors: number;
  warnings: number;
  /** 앞의 MAX_FINDINGS개만. */
  findings: Finding[];
}

export const MAX_FINDINGS = 50;
/** 같은 마디가 잇달아 이 수를 넘으면 지나친 되풀이다. */
export const MAX_REPEAT = 4;

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// 단조는 자연 단음계에 화성·가락 단음계의 올린 6·7음을 더해 받는다.
const MINOR = [0, 2, 3, 5, 7, 8, 9, 10, 11];

export function scaleOf(key: Key): number[] {
  const tonic = tonicClass(key.tonic);
  return (key.mode === "major" ? MAJOR : MINOR).map((step) => (tonic + step) % 12);
}

const EPS = 1e-6;
const round = (n: number) => Math.round(n * 1000) / 1000;

export function checkSong(song: SongContent): CheckResult {
  const found: Finding[] = [];
  const barLen = beatsPerBar(song.meter);

  const add = (level: Finding["level"], rule: Rule, section: Section, track: Track | undefined, start: number | undefined, message: string) => {
    const bar = start === undefined ? undefined : Math.floor((start + EPS) / barLen) + 1;
    const beat = start === undefined ? undefined : round(start - (bar! - 1) * barLen + 1);
    const where = [section.name, track?.name, bar === undefined ? undefined : `${bar}마디 ${beat}박`].filter(Boolean).join(" · ");
    found.push({ level, rule, section_id: section.id, track_id: track?.id, bar, beat, text: `${where}: ${message}` });
  };

  for (const section of song.sections) {
    const beats = sectionBeats(song, section);
    const key = section.key ?? song.key;
    const allowed = new Set([...scaleOf(key), ...(section.borrowed ?? [])]);
    if (!Object.values(section.notes).some((n) => n.length)) add("error", "empty", section, undefined, undefined, "음표가 하나도 없는 빈 구간이다");

    for (const track of song.tracks) {
      const inst = instrument(track.instrument)!;
      for (const [start, dur, pitch] of section.notes[track.id] ?? []) {
        if (start < -EPS || start + dur > beats + EPS) {
          add("error", "overflow", section, track, start, `${pitchName(pitch)} 음표(시작 ${start}, 길이 ${dur})가 구간 길이 ${beats}박을 벗어난다`);
        }
        if (inst.drums) {
          if (!(pitch in inst.drums)) add("error", "range", section, track, start, `${pitch}은 드럼에 없는 타악기 번호다`);
          continue;
        }
        const [low, high] = inst.range!;
        if (pitch < low || pitch > high) {
          add("error", "range", section, track, start, `${pitchName(pitch)}(${pitch})은 ${inst.name} 음역 ${low}~${high} 밖이다`);
        }
        if (!allowed.has(pitch % 12)) {
          add("error", "scale", section, track, start, `${pitchName(pitch)}은 ${keyName(key)} 음계에 없다(일부러 쓴 음이면 borrowed에 ${pitch % 12}을 적는다)`);
        }
      }
    }
  }

  // 되풀이는 구간을 건너 곡 순서대로 센다.
  for (const track of song.tracks.filter((t) => t.role === "melody")) {
    let last = "";
    let run = 0;
    for (const section of song.sections) {
      const bars = barsOf(section.notes[track.id] ?? [], barLen);
      for (let bar = 0; bar < section.bars; bar++) {
        const shape = bars.get(bar) ?? "";
        run = shape && shape === last ? run + 1 : 1;
        last = shape;
        if (shape && run === MAX_REPEAT + 1) {
          add("warning", "repeat", section, track, bar * barLen, `같은 마디가 ${MAX_REPEAT}번 넘게 잇달아 되풀이된다`);
        }
      }
    }
  }

  const errors = found.filter((f) => f.level === "error").length;
  // 잘라 낼 때 오류가 남게 앞세운다.
  found.sort((a, b) => Number(a.level === "warning") - Number(b.level === "warning"));
  return { passed: errors === 0, errors, warnings: found.length - errors, findings: found.slice(0, MAX_FINDINGS) };
}

/** 마디 번호(0부터) → 그 마디에서 시작하는 음표의 모양(세기는 보지 않는다). */
function barsOf(notes: Note[], barLen: number): Map<number, string> {
  const bars = new Map<number, string[]>();
  for (const [start, dur, pitch] of notes) {
    const bar = Math.floor((start + EPS) / barLen);
    const shapes = bars.get(bar) ?? [];
    shapes.push(`${round(start - bar * barLen)}:${round(dur)}:${pitch}`);
    bars.set(bar, shapes);
  }
  return new Map([...bars].map(([bar, shapes]) => [bar, shapes.sort().join(",")]));
}
