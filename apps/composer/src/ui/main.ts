/**
 * 작곡 앱 화면 — 곡 목록, 구간, 트랙, 피아노 롤, 재생 줄. 곡을 쓰는 것은 옆 대화의 세션이라 채팅은 없다.
 *
 * 고친 것은 먼저 화면에 반영하고 차례로 저장한다(고침 한 번이 판 하나). 저장이 옛 판이라 거절되면
 * 새 판을 읽고 알린다. 다른 쪽의 고침은 SSE로 받는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { sendChatContext } from "@hive/app-sdk/ui";
import type { CheckResult, Finding } from "../core/check.js";
import { INSTRUMENTS } from "../core/instruments.js";
import { beatsPerBar, type Note, type Song, type Track } from "../core/song.js";
import type { SongChange, SongSummary, VersionInfo } from "../core/store.js";
import { api, ApiError } from "./api.js";
import { createPlayer, renderWav, type Position } from "./audio/index.js";
import { timeline, type Span } from "./audio/timeline.js";
import { ask } from "./dialog.js";
import { h, replaceKeepingFocus } from "./dom.js";
import { formatTime, freeSpot, keyName, noteName, notesOf, sectionBeats, withNotes } from "./model.js";
import { closeOrphanPopup, menu, select } from "./popup.js";
import { createRoll } from "./roll.js";
import { followTheme } from "./theme.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const songsBox = $("songs");
const headBox = $("head");
const sectionsBox = $("sections");
const tracksBox = $("tracks");
const editBox = $("edit");
const findingsBox = $("findings");
const playButton = $<HTMLButtonElement>("play");
const stopButton = $<HTMLButtonElement>("stop");
const loopButton = $<HTMLButtonElement>("loop");
const position = $<HTMLInputElement>("position");
const time = $("time");
const notice = $("notice");

let songs: SongSummary[] = [];
let song: Song | undefined;
let check: CheckResult | undefined;
let versions: VersionInfo[] = [];
let sectionId: string | undefined;
let trackId: string | undefined;
let selected = -1;
let loop = false;
let showFindings = false;
let spans: Span[] = [];
let duration = 0;
/** 저장·읽기를 한 줄로 세운다. */
let queue: Promise<void> = Promise.resolve();
/** 곡마다 저장이 거절된 횟수 — 오르면 그 곡에 줄 서 있던 고침을 버린다. */
const rejected = new Map<string, number>();
/** 화면에서 벗어난 곡의 판 번호 — 그 곡에 남은 고침이 바탕으로 한다. */
const left = new Map<string, number>();
/** 줄 서 있는 고침 수 — 남아 있으면 새로 읽지 않는다(화면의 앞선 고침을 지우지 않고, 남의 고침을 덮지 않게). */
let pending = 0;
let loading: Promise<void> = Promise.resolve();
let ready = false;
let frame = 0;
let playingSection: string | undefined;

const player = createPlayer({ onPosition: showPosition });

const section = () => song?.sections.find((s) => s.id === sectionId);
const track = () => song?.tracks.find((t) => t.id === trackId);

const roll = createRoll($("roll"), $("space"), $<HTMLCanvasElement>("canvas"), $("playhead"), {
  select(index) {
    selected = index;
    renderEdit();
  },
  change(notes, index, what) {
    selected = index;
    saveNotes(notes, what);
  },
  refuse: (message) => say(message),
  add: () => addNote(),
  dragEnd: () => void (stale && reload()),
});
/** 끄는 동안 온 새 판은 놓은 뒤에 읽는다. */
let stale = false;

function say(message: string): void {
  notice.textContent = message;
  notice.hidden = !message;
  clearTimeout(Number(notice.dataset.timer));
  notice.dataset.timer = String(setTimeout(() => (notice.hidden = true), 6000));
}

const color = (index: number) => {
  const dark = getComputedStyle(document.documentElement).colorScheme === "dark";
  return `oklch(${dark ? 0.74 : 0.58} 0.14 ${[250, 160, 55, 330, 100, 200][index % 6]})`;
};

// ── 읽기와 저장 ──

function enqueue(job: () => Promise<void>): Promise<void> {
  queue = queue.then(job).catch((error: unknown) => fail(error));
  return queue;
}

/** 실패를 알리고 지금 곡을 다시 읽는다. `other`는 저장하지 못한 곡이 화면의 곡이 아닐 때의 이름. */
async function fail(error: unknown, other?: string): Promise<void> {
  const conflict = error instanceof ApiError && error.status === 409;
  const name = other === undefined ? "" : `「${other}」 `;
  say(
    conflict
      ? `${name}그사이 곡이 바뀌어 고친 것을 저장하지 않았습니다.${name ? "" : " 새 판을 보여 드립니다."}`
      : `${name}저장하지 못했습니다: ${(error as Error).message}`,
  );
  await fetchSong(song?.id).catch(() => say("곡을 읽지 못했습니다"));
}

/** 고침을 저장한다. 판 번호는 앞 고침이 저장된 뒤의 것을 싣는다. 그사이 다른 곡을 골라도 고친 곡에 저장한다. */
function save(write: (id: string, base: number) => Promise<{ version: number }>, base?: number): void {
  const { id, title } = song!;
  const mine = rejected.get(id) ?? 0;
  pending++;
  void enqueue(async () => {
    pending--;
    // 앞 고침이 거절된 곡이면 버린다(이미 알렸다). 마지막이면 화면을 저장된 판으로 맞춘다.
    if (mine !== (rejected.get(id) ?? 0)) {
      if (!pending) await fetchSong(song?.id);
      return;
    }
    let version: number;
    try {
      ({ version } = await write(id, base ?? (song?.id === id ? song.version : left.get(id)!)));
    } catch (error) {
      rejected.set(id, mine + 1);
      return fail(error, song?.id === id ? undefined : title);
    }
    // 남은 고침이 있거나 읽는 사이에 새로 생기면 판 번호만 올린다.
    const read = !pending && (await fetchSong(song?.id));
    if (read) return;
    if (song?.id === id) song = { ...song, version };
    else left.set(id, version);
  });
}

/** 읽는 사이에 지금 곡을 고쳤으면 싣지 않고 false — 그 고침의 저장이 끝나며 다시 읽는다. */
async function fetchSong(id: string | undefined): Promise<boolean> {
  songs = await api.list();
  const wanted = songs.some((s) => s.id === id) ? id : songs[0]?.id;
  if (!wanted) {
    show(undefined, undefined, []);
    return true;
  }
  const [read, list] = await Promise.all([api.read(wanted), api.versions(wanted)]);
  if (pending && wanted === song?.id) return false;
  show(read.song, read.check, list);
  return true;
}

/** 다른 쪽에서 바뀌었을 수 있다 — 저장이 끝난 뒤에 읽는다. */
function reload(): Promise<void> {
  if (roll.dragging) {
    stale = true;
    return Promise.resolve();
  }
  stale = false;
  return enqueue(async () => {
    if (!pending) await fetchSong(song?.id);
  });
}

function show(next: Song | undefined, nextCheck: CheckResult | undefined, nextVersions: VersionInfo[]): void {
  const switched = next?.id !== song?.id;
  if (switched) {
    if (song) left.set(song.id, song.version);
    ready = false;
    player.stop();
    player.setLoop(null);
    loop = false;
    showFindings = false;
  }
  const changed = switched || next?.version !== song?.version;
  const chosen = section() && notesOf(section()!, trackId ?? "")[selected];
  song = next;
  check = nextCheck;
  versions = nextVersions;
  if (!song?.sections.some((s) => s.id === sectionId) || switched) sectionId = song?.sections[0]?.id;
  if (!song?.tracks.some((t) => t.id === trackId) || switched) trackId = song?.tracks[0]?.id;
  // 새 판에서도 같은 음표면 고른 채로 둔다.
  if (changed) selected = chosen && section() ? notesOf(section()!, trackId ?? "").findIndex((n) => n.every((v, i) => v === chosen[i])) : -1;
  if (song && changed) load(song);
  if (!song) {
    spans = [];
    duration = 0;
  }
  render();
}

/** 소리에 곡을 싣는다. 재생 중이면 다음 구간 경계에서 넘어간다. */
function load(next: Song): void {
  const line = timeline(next);
  spans = line.spans;
  duration = line.duration;
  if (!ready) playButton.disabled = true;
  loading = loading
    .then(() => player.load(next))
    .then(
      () => {
        ready = true;
        playButton.disabled = false;
        showPosition(player.position());
      },
      (error: unknown) => say(`악기 음원을 읽지 못했습니다: ${(error as Error).message}`),
    );
}

/** 음표를 화면에 먼저 반영하고 저장한다. */
function saveNotes(notes: Note[], what: string): void {
  const [at, on] = [sectionId!, trackId!];
  song = withNotes(song!, at, on, notes);
  load(song);
  renderRoll();
  renderEdit();
  save((id, base) => api.section(id, at, { base_version: base, notes: { [on]: notes }, change: what }));
}

function updateTrack(id: string, change: Partial<Pick<Track, "muted" | "volume" | "instrument">>, what: string): void {
  song = { ...song!, tracks: song!.tracks.map((t) => (t.id === id ? { ...t, ...change } : t)) };
  renderTracks();
  save((songId, base) => api.update(songId, { base_version: base, update_tracks: [{ id, ...change }], change: what }));
}

// ── 그리기 ──

function render(): void {
  document.body.classList.toggle("empty", !song);
  renderSongs();
  renderHead();
  renderSections();
  renderTracks();
  renderRoll();
  renderEdit();
  renderFindings();
  closeOrphanPopup();
  if (!song) sendChatContext("");
  else announce();
}

let announced = "";
function announce(): void {
  const s = section();
  const t = track();
  const text = `곡 「${song!.title}」${s ? ` · 구간 ${s.name}` : ""}${t ? ` · 트랙 ${t.name}` : ""}`;
  const items = [`song_id=${song!.id}`, ...(s ? [`section_id=${s.id}`] : []), ...(t ? [`track_id=${t.id}`] : [])];
  const key = `${text}|${items.join()}`;
  if (key !== announced) sendChatContext(text, items);
  announced = key;
}

function pickSong(id: string): void {
  void enqueue(async () => void (await fetchSong(id)));
}

function renderSongs(): void {
  replaceKeepingFocus(
    songsBox,
    ...songs.map((s) =>
      h(
        "button",
        { type: "button", class: "song", "data-fk": s.id, "aria-current": s.id === song?.id ? "true" : undefined, click: () => pickSong(s.id) },
        h("b", {}, s.title),
        h("span", { class: "sub" }, `${keyName(s.key)}, ${formatTime(s.seconds)}`),
      ),
    ),
  );
}

/** 구간 id로 적힌 옛 판의 글은 지금 곡의 구간 이름으로 보인다. */
function changeText(current: Song, change: string): string {
  const named = current.sections.find((s) => change === `${s.id} 구간 고침`);
  return named ? `${named.name} 구간 고침` : change;
}

function renderHead(): void {
  if (!song) return replaceKeepingFocus(headBox);
  const current = song;
  const passed = check?.passed ?? true;
  const count = check ? check.errors + check.warnings : 0;
  replaceKeepingFocus(
    headBox,
    h("h1", {}, current.title),
    select("곡", songs.map((s) => ({ value: s.id, label: s.title })), current.id, pickSong, { class: "pick", "data-fk": "pick" }),
    h("span", { class: "sub meta" }, `${keyName(current.key)}, ${current.meter.join("/")}, ${current.bpm}`),
    ...(passed ? [h("span", { class: "ok" }, "검사 통과")] : []),
    ...(count
      ? [
          h(
            "button",
            { type: "button", class: passed ? "warn" : "bad", "data-fk": "check", "aria-expanded": String(showFindings), "aria-controls": "findings", click: toggleFindings },
            passed ? `주의 ${check!.warnings}` : `검사 오류 ${check!.errors}`,
          ),
        ]
      : []),
    h("span", { class: "sp" }),
    select(
      "판",
      [...versions].reverse().map((v) => ({ value: String(v.version), label: `${v.version}판, ${changeText(current, v.change)}` })),
      String(current.version),
      (value) => {
        const version = Number(value);
        if (version !== song!.version) save((id, base) => api.revert(id, { base_version: base, version }));
      },
      { class: "version", "data-fk": "version" },
    ),
    menu(
      "메뉴",
      [
        { value: "midi", label: "MIDI로 내려받기" },
        { value: "wav", label: "WAV로 내려받기" },
        { value: "rename", label: "이름 고치기" },
        { value: "lyrics", label: "가사" },
        { value: "delete", label: "곡 지우기" },
      ],
      (value) => void act(value),
      { "data-fk": "menu" },
    ),
  );
}

function download(url: string, name: string): void {
  const link = h("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
}

const fileName = (title: string, ext: string) => `${title.replace(/[\\/:*?"<>|]/g, "_")}.${ext}`;

async function act(what: string): Promise<void> {
  // 줄 선 고침이 저장된 뒤의 판을 바탕으로 한다.
  await queue;
  if (!song) return;
  const current = song;
  const version = current.version;
  if (what === "midi") return download(api.midiUrl(current.id), fileName(current.title, "mid"));
  if (what === "wav") {
    say("WAV를 만드는 중입니다…");
    try {
      const url = URL.createObjectURL(await renderWav(current));
      download(url, fileName(current.title, "wav"));
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      say("WAV를 내려받았습니다");
    } catch (error) {
      say(`WAV를 만들지 못했습니다: ${(error as Error).message}`);
    }
    return;
  }
  if (what === "rename") {
    const title = (await ask({ title: "이름 고치기", ok: "저장", value: current.title, maxLength: 200 }))?.trim();
    if (title && title !== current.title && song?.id === current.id) save((id, base) => api.update(id, { base_version: base, title, change: "이름 고침" }), version);
  } else if (what === "lyrics") {
    const lyrics = await ask({ title: "가사", ok: "저장", value: current.lyrics ?? "", multiline: true, maxLength: 20000 });
    if (lyrics !== undefined && lyrics !== (current.lyrics ?? "") && song?.id === current.id) {
      save((id, base) => api.update(id, { base_version: base, lyrics, change: "가사 고침" }), version);
    }
  } else if (what === "delete") {
    const yes = await ask({ title: "곡 지우기", message: `「${current.title}」을(를) 모든 판과 함께 지웁니다. 되돌릴 수 없습니다.`, ok: "지우기", danger: true });
    if (yes !== undefined) {
      void enqueue(async () => {
        await api.remove(current.id);
        await fetchSong(song?.id);
      });
    }
  }
}

function toggleFindings(): void {
  showFindings = !showFindings;
  renderHead();
  renderFindings();
}

function renderFindings(): void {
  const list = showFindings ? (check?.findings ?? []) : [];
  findingsBox.hidden = !list.length;
  replaceKeepingFocus(
    findingsBox,
    ...list.map((f, i) =>
      h("li", {}, h("button", { type: "button", class: f.level, "data-fk": `f${i}`, click: () => goTo(f) }, `${f.level === "error" ? "오류" : "주의"} · ${f.text}`)),
    ),
  );
}

/** 걸린 자리로 간다. */
function goTo(finding: Finding): void {
  chooseSection(finding.section_id);
  if (finding.track_id) chooseTrack(finding.track_id);
  const s = section();
  if (!s || finding.bar === undefined) return;
  const start = (finding.bar - 1) * beatsPerBar(song!.meter) + (finding.beat ?? 1) - 1;
  const index = notesOf(s, trackId!).findIndex((n) => Math.abs(n[0] - start) < 0.01);
  if (index >= 0) {
    roll.select(index);
    roll.reveal(index);
  }
  $("canvas").focus({ preventScroll: true });
}

function chooseSection(id: string): void {
  if (!song?.sections.some((s) => s.id === id)) return;
  const moved = id !== sectionId;
  sectionId = id;
  selected = -1;
  if (loop) player.setLoop(id);
  const span = spans.find((s) => s.id === id);
  if (span && (moved || !player.position().playing)) {
    playingSection = id;
    player.seek(span.start);
  }
  renderSections();
  renderRoll();
  renderEdit();
  announce();
}

function chooseTrack(id: string): void {
  if (trackId === id) return;
  trackId = id;
  selected = -1;
  renderTracks();
  renderRoll();
  renderEdit();
  announce();
}

function renderSections(): void {
  replaceKeepingFocus(
    sectionsBox,
    ...(song?.sections ?? []).map((s) => {
      const button = h(
        "button",
        { type: "button", class: "section", "data-fk": s.id, "data-id": s.id, "aria-pressed": String(s.id === sectionId), click: () => chooseSection(s.id) },
        h("b", {}, s.name),
        h("span", { class: "sub" }, `${s.bars}마디, ${s.bpm ?? song!.bpm}`),
      );
      button.style.flexGrow = String(s.bars);
      return button;
    }),
  );
}

function renderTracks(): void {
  replaceKeepingFocus(
    tracksBox,
    ...(song?.tracks ?? []).map((t, i) => {
      const instruments = Object.entries(INSTRUMENTS)
        .filter(([, inst]) => "drums" in inst === (t.role === "drums"))
        .map(([value, inst]) => ({ value, label: inst.name }));
      const volume = h("input", { type: "range", min: 0, max: 100, "data-fk": `v-${t.id}`, "aria-label": `${t.name} 음량` });
      volume.value = String(Math.round(t.volume * 100));
      volume.addEventListener("input", () => void player.setTrack(t.id, { volume: Number(volume.value) / 100 }));
      volume.addEventListener("change", () => updateTrack(t.id, { volume: Number(volume.value) / 100 }, `${t.name} 음량`));
      const card = h(
        "div",
        { class: `track${t.id === trackId ? " on" : ""}${t.muted ? " off" : ""}` },
        h("span", { class: "dot" }),
        h("button", { type: "button", class: "name", "data-fk": `n-${t.id}`, "aria-pressed": String(t.id === trackId), click: () => chooseTrack(t.id) }, t.name),
        h(
          "button",
          {
            type: "button",
            class: "mute",
            "data-fk": `m-${t.id}`,
            "aria-label": `${t.name} 끄기`,
            "aria-pressed": String(t.muted),
            click: () => {
              void player.setTrack(t.id, { muted: !t.muted });
              updateTrack(t.id, { muted: !t.muted }, `${t.name} ${t.muted ? "켬" : "끔"}`);
            },
          },
          t.muted ? "꺼짐" : "끄기",
        ),
        select(`${t.name} 악기`, instruments, t.instrument, (value) => value !== t.instrument && updateTrack(t.id, { instrument: value }, `${t.name} 악기`), {
          class: "instrument",
          "data-fk": `i-${t.id}`,
        }),
        volume,
      );
      card.style.setProperty("--c", color(i));
      return card;
    }),
  );
  closeOrphanPopup();
}

/** 롤에 마지막으로 보인 곡·구간·트랙. */
let shown = "";

function renderRoll(): void {
  const s = section();
  const t = track();
  if (!song || !s || !t) return roll.set(undefined, -1);
  const view = `${song.id}/${s.id}/${t.id}`;
  const drums = t.role === "drums";
  roll.set(
    {
      track: t,
      notes: notesOf(s, t.id),
      // 드럼 번호는 음높이가 아니라 서로 비추지 않는다.
      ghosts: drums ? [] : song.tracks.flatMap((other, i) => (other.id === t.id || other.role === "drums" ? [] : [{ color: color(i), notes: notesOf(s, other.id) }])),
      color: color(song.tracks.indexOf(t)),
      beats: sectionBeats(song, s),
      beatsPerBar: beatsPerBar(song.meter),
    },
    selected,
  );
  if (view !== shown) roll.center();
  shown = view;
  showPosition(player.position());
}

function addNote(): void {
  const s = section();
  const t = track();
  if (!song || !s || !t) return;
  const notes = notesOf(s, t.id);
  const near = notes[selected];
  const rows = roll.rows();
  const pitch = near?.[2] ?? notes[0]?.[2] ?? rows[Math.floor(rows.length / 2)]!;
  const start = freeSpot(notes, pitch, near ? near[0] + near[1] : 0, sectionBeats(song, s));
  if (start === undefined) return say("이 높이에는 빈 자리가 없습니다");
  roll.add(start, pitch);
  roll.reveal(selected);
}

function renderEdit(): void {
  const s = section();
  const t = track();
  if (!s || !t) return replaceKeepingFocus(editBox);
  // 끄는 중에는 음표가 아직 저장 전이라 롤의 것을 읽는다.
  const note = roll.note(selected);
  const per = beatsPerBar(song!.meter);
  // 단추는 늘 둔다 — 고를 때 줄 높이가 바뀌면 끄는 중에 롤이 밀린다.
  const button = (label: string, run: () => void, disabled = !note) => h("button", { type: "button", "data-fk": label, disabled, click: run }, label);
  replaceKeepingFocus(
    editBox,
    h(
      "span",
      { class: "what", role: "status" },
      note ? `${Math.floor(note[0] / per) + 1}마디 ${Math.round(((note[0] % per) + 1) * 100) / 100}박, ${noteName(t, note[2])}, 길이 ${note[1]}박` : "음표를 누르면 고칠 수 있다",
    ),
    button("더하기", addNote, false),
    button("왼쪽", () => roll.nudge(-0.25, 0, 0)),
    button("오른쪽", () => roll.nudge(0.25, 0, 0)),
    button("위로", () => roll.nudge(0, 1, 0)),
    button("아래로", () => roll.nudge(0, -1, 0)),
    button("짧게", () => roll.nudge(0, 0, -0.25)),
    button("길게", () => roll.nudge(0, 0, 0.25)),
    button("지우기", () => roll.remove()),
    h("span", { class: "sub hint" }, "음표를 끌어 옮기고, 빈 칸을 두 번 눌러 더한다"),
  );
}

// ── 재생 줄 ──

function showPosition(at: Position): void {
  const total = Math.round(duration);
  position.value = String(duration ? Math.round((at.seconds / duration) * 1000) : 0);
  position.setAttribute("aria-valuetext", formatTime(at.seconds));
  time.textContent = `${formatTime(at.seconds)} / ${formatTime(total)}`;
  playButton.textContent = at.playing ? "멈춤" : "재생";
  if (at.playing && at.sectionId !== playingSection) {
    playingSection = at.sectionId;
    if (at.sectionId && at.sectionId !== sectionId && !roll.dragging && song?.sections.some((s) => s.id === at.sectionId)) {
      sectionId = at.sectionId;
      selected = -1;
      renderSections();
      renderRoll();
      renderEdit();
      announce();
    }
  }
  const span = spans.find((s) => s.id === sectionId);
  const inside = span && at.seconds >= span.start && at.seconds < span.end && (at.playing || at.seconds > 0);
  roll.playhead(inside ? (at.seconds - span.start) / span.secondsPerBeat : undefined, at.playing);
  if (at.playing && !frame) frame = requestAnimationFrame(animate);
}

function animate(): void {
  frame = 0;
  showPosition(player.position());
}

playButton.addEventListener("click", () => {
  if (player.position().playing) player.pause();
  else {
    playingSection = undefined;
    // 자동 재생 제한 때문에 누른 그 처리 안에서 바로 부른다.
    player.play().catch((error: unknown) => say(`재생하지 못했습니다: ${(error as Error).message}`));
  }
});
stopButton.addEventListener("click", () => {
  player.stop();
  if (!loop && song?.sections[0]) chooseSection(song.sections[0].id);
});
loopButton.addEventListener("click", () => {
  loop = !loop;
  loopButton.setAttribute("aria-pressed", String(loop));
  player.setLoop(loop ? (sectionId ?? null) : null);
});
position.addEventListener("input", () => {
  const to = (Number(position.value) / 1000) * duration;
  playingSection = undefined;
  player.seek(Math.min(to, Math.max(0, duration - 0.01)));
  const span = spans.find((s) => to < s.end) ?? spans.at(-1);
  if (span && span.id !== sectionId) {
    sectionId = span.id;
    selected = -1;
    if (loop) player.setLoop(span.id);
    renderSections();
    renderRoll();
    renderEdit();
    announce();
  }
});

// ── 시작 ──

followTheme(() => {
  renderTracks();
  renderRoll();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  renderTracks();
  renderRoll();
});

const events = new EventSource("./ui/events");
events.addEventListener("message", (event) => {
  const change = JSON.parse(event.data) as SongChange;
  void enqueue(async () => {
    // 저장 중이면 저장이 끝나며 읽는다. 내가 저장해 이미 읽은 판이면 그대로 둔다.
    if (pending) return;
    if (change.song_id === song?.id && !change.deleted && change.version <= song.version) return;
    if (roll.dragging) stale = true;
    else await fetchSong(song?.id);
  });
});
// 끊겼다 다시 붙으면 그사이 바뀐 것을 읽는다.
events.addEventListener("open", () => void reload());

/** 시험·재기용 창구. */
Object.assign(window, { composer: { player, roll } });
