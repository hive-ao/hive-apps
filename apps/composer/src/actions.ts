/**
 * AI가 부르는 앱 동작. 화면 서버도 같은 처리를 부른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { Action, InputSchema } from "@hive/app-sdk";
import {
  BadInput,
  checkSong,
  INSTRUMENTS,
  MAX_REPEAT,
  parseContent,
  pitchName,
  ROLES,
  text,
  updateSong,
  writeSection,
  type Instrument,
  type Song,
  type SongStore,
} from "./core/index.js";

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const obj = (description: string) => ({ type: "object", description });
const arr = (description: string) => ({ type: "array", description });

const SONG_ID = str("곡 id(song_list)");
const BASE = num("고치기 전에 읽은 판 번호. 지금 판과 다르면 거절한다");
const CHANGE = str("이 판에서 한 일 한 줄(판 목록에 보인다). 비우면 자동");
const KEY_SHAPE = '{"tonic":"C","mode":"major"|"minor"}';
const NOTES_SHAPE = "트랙 id → [[시작, 길이, 높이, 세기], …]. 시작은 구간 처음부터 센 박(4분음표=1), 높이는 MIDI(60=가운데 도), 세기 1~127";
const TRACK_SHAPE = `{id, name?, role: ${ROLES.join("|")}, instrument?: ${Object.keys(INSTRUMENTS).join("|")}, volume?: 0~1, muted?}`;
const SECTION_SHAPE = `{id, name?, bars, bpm?, key?: ${KEY_SHAPE}, borrowed?: [음이름 0~11], notes?: {${NOTES_SHAPE}}}`;

const SONG_FIELDS = {
  title: str("곡 제목"),
  bpm: num("40~240, 기본 100"),
  meter: arr("[박 수, 음표 단위], 기본 [4,4]"),
  key: obj(`${KEY_SHAPE}, 기본 C major`),
  lyrics: str("가사(글로만 적어 둔다)"),
};

const schema = (properties: Record<string, unknown>, required: string[] = []): InputSchema => ({ type: "object", properties, required });

/** song_create의 예 — 안내에 싣고, 시험이 그대로 불러 본다. */
export const EXAMPLE_CREATE = {
  title: "작은 예",
  bpm: 90,
  key: { tonic: "C", mode: "major" },
  tracks: [
    { id: "chords", name: "코드", role: "chords", instrument: "piano" },
    { id: "bass", name: "베이스", role: "bass" },
    { id: "melody", name: "멜로디", role: "melody", instrument: "vibraphone" },
    { id: "drums", name: "드럼", role: "drums" },
  ],
  sections: [
    {
      id: "verse",
      name: "절",
      bars: 2,
      notes: {
        chords: [[0, 4, 60, 70], [0, 4, 64, 70], [0, 4, 67, 70], [4, 4, 55, 70], [4, 4, 59, 70], [4, 4, 62, 70]],
        bass: [[0, 4, 36, 90], [4, 4, 43, 90]],
        melody: [[0, 1, 72, 90], [1, 1, 76, 85], [2, 2, 79, 85], [4, 2, 74, 85], [6, 2, 71, 80]],
        drums: [[0, 0.5, 36, 100], [1, 0.5, 38, 90], [2, 0.5, 36, 100], [3, 0.5, 38, 90], [4, 0.5, 36, 100], [5, 0.5, 38, 90], [6, 0.5, 36, 100], [7, 0.5, 38, 90]],
      },
    },
  ],
};

/** 구간 하나를 고치는 예 — 실은 트랙(melody)만 바뀐다. */
export const EXAMPLE_SECTION_WRITE = {
  section_id: "verse",
  bpm: 110,
  notes: { melody: [[0, 2, 79, 95], [2, 2, 76, 90], [4, 4, 74, 90]] },
};

function instrumentLine([id, inst]: [string, Instrument]): string {
  if (inst.drums) {
    return `- ${id}(${inst.name}, role drums 전용): ${Object.entries(inst.drums).map(([n, name]) => `${n} ${name}`).join(", ")}`;
  }
  const [low, high] = inst.range!;
  return `- ${id}(${inst.name}): ${low}~${high} (${pitchName(low)}~${pitchName(high)})`;
}

function guide(): string {
  return [
    "# 작곡 안내",
    "",
    "## 곡 형식",
    `- 곡: title, bpm, meter [4,4](배열 — 문자열 "4/4"는 거절한다), key ${KEY_SHAPE}, lyrics?, tracks, sections`,
    `- 트랙: ${TRACK_SHAPE}`,
    `- 구간: ${SECTION_SHAPE}. bpm·key를 비우면 곡의 값이다`,
    `- 음표: ${NOTES_SHAPE}. 구간 끝(마디 수 × 한 마디 박)을 넘기지 않는다. 같은 트랙에서 같은 높이는 겹칠 수 없다`,
    "",
    "## 악기와 음역",
    ...Object.entries(INSTRUMENTS).map(instrumentLine),
    "",
    "## 검사 — 바꾸는 동작의 답과 song_check에 온다. 오류가 0이면 통과다",
    "- 오류: 구간 길이를 벗어난 음표, 음역 밖(드럼은 없는 번호), 음표 없는 구간, 조에 없는 음",
    "- 조: 구간의 key(없으면 곡의 key) 음계. 단조는 6·7음을 올린 꼴도 받는다. 일부러 쓴 음은 그 구간 borrowed에 음이름(C=0 … B=11)을 적는다",
    `- 주의: 멜로디에서 같은 마디가 잇달아 ${MAX_REPEAT}번을 넘는다`,
    "",
    "## 권하는 순서",
    "1. 구간 뼈대 — song_create에 트랙과 구간(id·name·bars)을 싣는다",
    "2. 코드 → 3. 베이스 → 4. 멜로디 → 5. 드럼 — 구간마다 section_write",
    "6. song_check로 오류를 0으로 만든다",
    "",
    "## 고치기",
    "- 먼저 song_read(section_id·track_id로 좁힌다)로 읽고, 답의 version을 base_version으로 싣는다",
    "- section_write는 notes에 실은 트랙만 바꾼다(빈 배열이면 지운다). 다른 구간은 그대로다",
    "- 앞 판은 남는다. song_versions로 보고 song_revert로 되돌린다",
    "",
    "## 예: song_create",
    "```json",
    JSON.stringify(EXAMPLE_CREATE),
    "```",
    "## 예: 절의 멜로디와 빠르기만 고치기 — section_write(song_id·base_version을 더해서)",
    "```json",
    JSON.stringify(EXAMPLE_SECTION_WRITE),
    "```",
  ].join("\n");
}

function id(value: unknown): string {
  if (typeof value !== "string" || !value) throw new BadInput("song_id가 있어야 한다(song_list)");
  return value;
}

function version(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value)) throw new BadInput("version: 판 번호(정수)여야 한다");
  return value as number;
}

const label = (value: unknown, fallback: string) => (value === undefined ? fallback : text(value, "change"));

const changed = (song: Song) => ({ song_id: song.id, version: song.version, check: checkSong(song) });

/** 구간·트랙으로 좁혀 읽는다. 구간을 좁혀도 곡의 구성은 알 수 있게 section_order를 싣는다. */
function narrow(song: Song, sectionId: unknown, trackId: unknown) {
  if (sectionId === undefined && trackId === undefined) return song;
  if (sectionId !== undefined && !song.sections.some((s) => s.id === sectionId)) throw new BadInput(`없는 구간이다: ${String(sectionId)}`);
  if (trackId !== undefined && !song.tracks.some((t) => t.id === trackId)) throw new BadInput(`없는 트랙이다: ${String(trackId)}`);
  return {
    ...song,
    tracks: song.tracks.filter((t) => trackId === undefined || t.id === trackId),
    sections: song.sections
      .filter((s) => sectionId === undefined || s.id === sectionId)
      .map((s) => ({ ...s, notes: Object.fromEntries(Object.entries(s.notes).filter(([t]) => trackId === undefined || t === trackId)) })),
    section_order: song.sections.map(({ id, name, bars }) => ({ id, name, bars })),
  };
}

export function composerActions(store: SongStore): Record<string, Action> {
  return {
    guide: {
      description: "작곡 안내 — 곡 형식, 악기와 음역, 검사 규칙, 권하는 순서, 예. 곡을 쓰기 전에 먼저 읽는다",
      handler: guide,
    },
    song_list: {
      description: "곡 목록(id·제목·지금 판·빠르기·조·길이(초))",
      handler: () => ({ songs: store.list() }),
    },
    song_read: {
      description: "곡 읽기. section_id·track_id로 좁히면 그 구간·트랙의 음표만 온다. version을 주면 옛 판을 읽는다",
      inputSchema: schema({ song_id: SONG_ID, version: num("판 번호, 비우면 지금 판"), section_id: str("구간 id"), track_id: str("트랙 id") }, ["song_id"]),
      handler: (a) => narrow(store.read(id(a.song_id), version(a.version)), a.section_id, a.track_id),
    },
    song_create: {
      description: `새 곡. 트랙·구간·음표를 한 번에 실을 수 있다. tracks: [${TRACK_SHAPE}], sections: [${SECTION_SHAPE}]. 답: song_id·version·검사 결과`,
      inputSchema: schema({ ...SONG_FIELDS, tracks: arr(TRACK_SHAPE), sections: arr(SECTION_SHAPE), change: CHANGE }, ["title"]),
      handler: ({ change, ...content }) => changed(store.create(parseContent(content), label(change, "새 곡"))),
    },
    song_update: {
      description:
        "곡 정보를 고치고 트랙·구간을 더하고 빼고 순서를 바꾼다. 음표와 구간의 길이·빠르기·조는 section_write다. 답: 새 version·검사 결과",
      inputSchema: schema(
        {
          song_id: SONG_ID,
          base_version: BASE,
          ...SONG_FIELDS,
          add_tracks: arr(`[${TRACK_SHAPE}]`),
          update_tracks: arr("[{id, 바꿀 칸…}]"),
          remove_tracks: arr("[트랙 id] — 그 트랙의 음표도 지운다"),
          add_sections: arr(`[${SECTION_SHAPE}] — 끝에 붙인다`),
          remove_sections: arr("[구간 id]"),
          section_order: arr("[구간 id] — 모든 구간을 새 순서로"),
          change: CHANGE,
        },
        ["song_id", "base_version"],
      ),
      handler: ({ song_id, base_version, change, ...patch }) =>
        changed(store.update(id(song_id), base_version, label(change, "곡 정보 고침"), (song) => updateSong(song, patch))),
    },
    section_write: {
      description: `구간 하나를 고친다. notes(${NOTES_SHAPE})에 실은 트랙만 바꾸고 빈 배열은 지운다. 다른 구간은 그대로다. 답: 새 version·검사 결과`,
      inputSchema: schema(
        {
          song_id: SONG_ID,
          base_version: BASE,
          section_id: str("구간 id"),
          name: str("구간 이름"),
          bars: num("마디 수 1~256"),
          bpm: { type: ["number", "null"], description: "이 구간의 빠르기. null이면 곡의 값" },
          key: { type: ["object", "null"], description: `이 구간의 조 ${KEY_SHAPE}. null이면 곡의 값` },
          borrowed: arr("일부러 쓴 조 밖 음이름 [0~11]"),
          notes: obj(NOTES_SHAPE),
          change: CHANGE,
        },
        ["song_id", "base_version", "section_id"],
      ),
      handler: ({ song_id, base_version, section_id, change, ...patch }) => {
        // 판 글은 사람이 아는 구간 이름으로 적는다. 이 호출이 이름을 바꾸면 새 이름이다.
        const name = patch.name ?? store.read(id(song_id)).sections.find((s) => s.id === section_id)?.name ?? section_id;
        return changed(
          store.update(id(song_id), base_version, label(change, `${String(name)} 구간 고침`), (song) =>
            writeSection(song, String(section_id), patch),
          ),
        );
      },
    },
    song_check: {
      description: "곡 검사 — 구간·트랙·마디·박을 짚어 오류와 주의를 돌려준다",
      inputSchema: schema({ song_id: SONG_ID, version: num("판 번호, 비우면 지금 판") }, ["song_id"]),
      handler: (a) => checkSong(store.read(id(a.song_id), version(a.version))),
    },
    song_versions: {
      description: "곡의 판 목록(판 번호·그 판에서 한 일·시각)",
      inputSchema: schema({ song_id: SONG_ID }, ["song_id"]),
      handler: (a) => ({ versions: store.versions(id(a.song_id)) }),
    },
    song_revert: {
      description: "옛 판의 내용으로 새 판을 만든다. 옛 판은 모두 남는다. 답: 새 version·검사 결과",
      inputSchema: schema({ song_id: SONG_ID, base_version: BASE, version: num("되돌아갈 판") }, ["song_id", "base_version", "version"]),
      handler: (a) => changed(store.revert(id(a.song_id), a.base_version, a.version)),
    },
    song_delete: {
      description: "곡을 모든 판과 함께 지운다 — 되돌릴 수 없다",
      inputSchema: schema({ song_id: SONG_ID }, ["song_id"]),
      write: true,
      handler: (a) => {
        store.remove(id(a.song_id));
        return { deleted: a.song_id };
      },
    },
  };
}
