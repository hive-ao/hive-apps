/**
 * 악기 목록과 음역 — 검사·안내·MIDI·재생이 함께 쓰는 한 벌이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
export interface Instrument {
  name: string;
  /** General MIDI 음색 번호(0부터). 드럼은 채널 10을 쓰므로 뜻이 없다. */
  program: number;
  /** 낼 수 있는 가장 낮은·높은 MIDI 높이. 드럼은 쓰지 않는다. */
  range?: [low: number, high: number];
  /** 드럼만 — 낼 수 있는 타악기 번호와 이름. */
  drums?: Record<number, string>;
}

export const INSTRUMENTS = {
  piano: { name: "피아노", program: 0, range: [21, 108] },
  vibraphone: { name: "비브라폰", program: 11, range: [53, 89] },
  harp: { name: "하프", program: 46, range: [24, 103] },
  bass: { name: "베이스", program: 33, range: [28, 67] },
  pad: { name: "패드", program: 89, range: [36, 96] },
  lead: { name: "리드", program: 80, range: [48, 96] },
  drums: {
    name: "드럼",
    program: 0,
    drums: {
      36: "킥",
      37: "림샷",
      38: "스네어",
      41: "낮은 탐",
      42: "닫힌 하이햇",
      44: "페달 하이햇",
      45: "가운데 탐",
      46: "열린 하이햇",
      48: "높은 탐",
      49: "크래시",
      51: "라이드",
    },
  },
} satisfies Record<string, Instrument>;

export type InstrumentId = keyof typeof INSTRUMENTS;

export function instrument(id: string): Instrument | undefined {
  return Object.hasOwn(INSTRUMENTS, id) ? INSTRUMENTS[id as InstrumentId] : undefined;
}

/** MIDI 높이를 음 이름으로 — 60은 C4. */
export function pitchName(pitch: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}
