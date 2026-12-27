/**
 * 피아노 롤 — 보이는 만큼만 캔버스에 그린다(긴 곡·많은 음표에도 캔버스 크기가 화면을 넘지 않는다).
 * 음표를 끌어 옮기고(오른쪽 끝을 끌면 길이), 빈 칸을 두 번 눌러 더한다. 끌기 한 번이 고침 한 번이다.
 * 키보드: ←→ 옮김, ↑↓ 높이, Shift+←→ 길이, Enter 더하기, Delete 지우기, PageUp·PageDown 음표 고르기.
 * 터치: 고른 음표만 끌린다(그 밖을 밀면 화면이 구른다).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { Note, Track } from "../core/song.js";
import { clampNote, noteName, overlaps, rowsFor, STEP } from "./model.js";

export interface RollData {
  track: Track;
  notes: Note[];
  /** 뒤에 흐리게 비치는 다른 트랙의 음표. */
  ghosts: { color: string; notes: Note[] }[];
  color: string;
  beats: number;
  beatsPerBar: number;
}

export interface RollEvents {
  select: (index: number) => void;
  /** 음표 목록이 바뀌었다 — 저장한다. */
  change: (notes: Note[], selected: number, what: string) => void;
  refuse: (message: string) => void;
  /** Enter — 새 음표를 청한다. */
  add: () => void;
  dragEnd: () => void;
}

const HEAD = 20;
const EDGE = 8;

export function createRoll(scroller: HTMLElement, space: HTMLElement, canvas: HTMLCanvasElement, head: HTMLElement, events: RollEvents) {
  const g = canvas.getContext("2d")!;
  let data: RollData | undefined;
  let rows: number[] = [];
  let selected = -1;
  let rowHeight = 15;
  let beatWidth = 30;
  let keys = 44;
  let playBeat: number | undefined;
  let drag: { pointer: number; index: number; resize: boolean; dx: number; from: Note; notes: Note[]; moved: boolean } | undefined;

  const phone = () => innerWidth <= 700;

  function layout(): void {
    if (!data) return;
    rowHeight = phone() ? 20 : 15;
    keys = data.track.role === "drums" ? 76 : 44;
    const width = scroller.clientWidth;
    const height = scroller.clientHeight;
    beatWidth = Math.max(phone() ? 44 : 26, (width - keys) / data.beats);
    if (!drag) rows = rowsFor(data.track, data.notes, Math.floor((height - HEAD) / rowHeight));
    space.style.width = `${Math.max(width, Math.floor(keys + data.beats * beatWidth))}px`;
    space.style.height = `${Math.max(height, HEAD + rows.length * rowHeight)}px`;
    const ratio = devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }

  const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const noteX = (beat: number) => keys + beat * beatWidth - scroller.scrollLeft;
  const rowY = (row: number) => HEAD + row * rowHeight - scroller.scrollTop;

  function box([start, dur, pitch]: Note): [number, number, number, number] | undefined {
    const row = rows.indexOf(pitch);
    if (row < 0) return undefined;
    return [noteX(start), rowY(row) + 1, Math.max(dur * beatWidth - 1, 5), rowHeight - 2];
  }

  function draw(): void {
    if (!data) return;
    const width = scroller.clientWidth;
    const height = scroller.clientHeight;
    const [foreground, muted, border, faint, card] = ["--foreground", "--muted", "--border", "--muted-foreground", "--card"].map(css) as [string, string, string, string, string];
    g.clearRect(0, 0, width, height);
    g.font = "11px system-ui, sans-serif";
    g.textBaseline = "middle";
    const drums = data.track.role === "drums";

    for (const [row, pitch] of rows.entries()) {
      const y = rowY(row);
      if (y + rowHeight < HEAD || y > height) continue;
      if (drums ? row % 2 : [1, 3, 6, 8, 10].includes(pitch % 12)) {
        g.fillStyle = muted;
        g.fillRect(keys, y, width, rowHeight);
      }
      if (!drums && pitch % 12 === 0) {
        g.fillStyle = border;
        g.fillRect(0, y + rowHeight - 1, width, 1);
      }
    }
    const end = Math.min(data.beats, Math.ceil((scroller.scrollLeft + width) / beatWidth));
    for (let beat = Math.floor(scroller.scrollLeft / beatWidth); beat <= end; beat++) {
      const bar = beat % data.beatsPerBar === 0;
      g.globalAlpha = bar ? 1 : 0.45;
      g.fillStyle = border;
      g.fillRect(noteX(beat), bar ? 0 : HEAD, 1, height);
    }
    g.globalAlpha = 0.18;
    for (const ghost of data.ghosts) {
      g.fillStyle = ghost.color;
      for (const note of ghost.notes) {
        const b = box(note);
        if (b && b[0] < width && b[0] + b[2] > keys) g.fillRect(b[0], b[1] + 1, b[2], b[3] - 2);
      }
    }
    g.globalAlpha = 1;
    for (const [i, note] of data.notes.entries()) {
      const b = box(note);
      if (!b || b[0] > width || b[0] + b[2] < keys) continue;
      g.fillStyle = data.color;
      g.beginPath();
      g.roundRect(...b, 3);
      g.fill();
      if (i === selected) {
        g.strokeStyle = foreground;
        g.lineWidth = 2;
        g.stroke();
      }
    }
    // 마디 머리와 음 이름은 굴려도 제자리다.
    g.fillStyle = card;
    g.fillRect(0, 0, width, HEAD);
    g.fillStyle = faint;
    for (let beat = 0; beat < data.beats; beat += data.beatsPerBar) g.fillText(`${beat / data.beatsPerBar + 1}마디`, noteX(beat) + 5, HEAD / 2);
    g.fillStyle = card;
    g.fillRect(0, 0, keys, height);
    g.fillStyle = faint;
    for (const [row, pitch] of rows.entries()) {
      const y = rowY(row);
      if (y < HEAD - rowHeight / 2 || y > height) continue;
      if (drums || pitch % 12 === 0 || row === 0) g.fillText(noteName(data.track, pitch), 6, y + rowHeight / 2);
    }
    g.fillStyle = border;
    g.fillRect(keys - 1, 0, 1, height);
    placeHead();
  }

  function placeHead(): void {
    head.hidden = playBeat === undefined;
    if (playBeat === undefined) return;
    head.style.transform = `translateX(${keys + playBeat * beatWidth}px)`;
    head.style.visibility = noteX(playBeat) < keys ? "hidden" : "";
  }

  /** 화면 좌표 → [박, 줄]. */
  function at(event: { clientX: number; clientY: number }): [beat: number, row: number, x: number, y: number] {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    return [(x + scroller.scrollLeft - keys) / beatWidth, Math.floor((y + scroller.scrollTop - HEAD) / rowHeight), x, y];
  }

  function hit(event: { clientX: number; clientY: number }): { index: number; resize: boolean } | undefined {
    const [, , x, y] = at(event);
    if (!data || x < keys || y < HEAD) return undefined;
    // 겹쳐 보일 때는 고른 것, 그다음 위에 그린 것이 잡힌다.
    for (const i of [selected, ...data.notes.keys()].filter((i) => i >= 0).sort((a, b) => Number(b === selected) - Number(a === selected) || b - a)) {
      const b = data.notes[i] && box(data.notes[i]!);
      if (b && x >= b[0] && x <= b[0] + Math.max(b[2], 8) && y >= b[1] - 1 && y <= b[1] + b[3] + 1) {
        return { index: i, resize: b[2] > EDGE * 2 && x > b[0] + b[2] - EDGE };
      }
    }
    return undefined;
  }

  function select(index: number): void {
    selected = index;
    events.select(index);
    draw();
  }

  /** 고친 음표를 넣는다 — 같은 높이가 겹치면 거절한다. */
  function put(index: number, note: Note, what: string): boolean {
    if (!data) return false;
    if (overlaps(data.notes, index, note)) {
      events.refuse("같은 높이의 음표와 겹쳐 고칠 수 없습니다");
      return false;
    }
    const notes = [...data.notes];
    if (index < 0) index = notes.push(note) - 1;
    else notes[index] = note;
    data.notes = notes;
    selected = index;
    events.change(notes, index, what);
    return true;
  }

  const api = {
    set(next: RollData | undefined, index: number): void {
      data = next;
      selected = index;
      layout();
    },
    layout,
    draw,
    /** 처음으로 굴리고 음표의 가운데 높이를 화면 가운데에 둔다. */
    center(): void {
      if (!data) return;
      const found = data.notes.map((n) => rows.indexOf(n[2])).sort((a, b) => a - b);
      const middle = found.length ? (found[0]! + found.at(-1)!) / 2 : rows.length / 2;
      scroller.scrollLeft = 0;
      scroller.scrollTop = HEAD + (middle + 0.5) * rowHeight - scroller.clientHeight / 2;
      draw();
    },
    get dragging() {
      return Boolean(drag);
    },
    /** 재생 줄 — 구간 처음부터 센 박. 밖이면 `undefined`. */
    playhead(beat: number | undefined, follow: boolean): void {
      playBeat = beat;
      if (follow && beat !== undefined) {
        const x = noteX(beat);
        if (x < keys || x > scroller.clientWidth - 8) scroller.scrollLeft = beat * beatWidth;
      }
      placeHead();
    },
    reveal(index: number): void {
      const note = data?.notes[index];
      if (!note) return;
      const x = noteX(note[0]);
      if (x < keys || x > scroller.clientWidth - 24) scroller.scrollLeft = note[0] * beatWidth - 8;
      const row = rows.indexOf(note[2]);
      const y = rowY(row);
      if (y < HEAD || y > scroller.clientHeight - rowHeight) scroller.scrollTop = row * rowHeight - scroller.clientHeight / 3;
      draw();
    },
    /** 음표의 화면 좌표(가운데) — 시험이 끌 자리를 찾는다. */
    point(index: number): { x: number; y: number; width: number } | undefined {
      const note = data?.notes[index];
      const b = note && box(note);
      if (!b) return undefined;
      const rect = canvas.getBoundingClientRect();
      return { x: rect.left + b[0] + b[2] / 2, y: rect.top + b[1] + b[3] / 2, width: b[2] };
    },
    select,
    put,
    remove(): void {
      if (!data || selected < 0 || !data.notes[selected]) return;
      const notes = data.notes.filter((_, i) => i !== selected);
      data.notes = notes;
      selected = -1;
      events.change(notes, -1, "음표 지움");
    },
    /** 고른 음표를 옮긴다·늘인다. */
    nudge(beats: number, pitches: number, length: number): void {
      const note = data?.notes[selected];
      if (!data || !note) return;
      let [start, dur, pitch, vel] = note;
      // 드럼은 다음 타악기 줄로 간다.
      if (pitches) pitch = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(pitch) - pitches))]!;
      const next = clampNote([start + beats, Math.min(dur + length, data.beats - start), pitch, vel], data.beats);
      if (next.every((v, i) => v === note[i])) return;
      if (put(selected, next, length ? "음표 길이" : "음표 옮김")) api.reveal(selected);
    },
    add(start: number, pitch: number): void {
      if (data) put(-1, clampNote([start, 0.5, pitch, 90], data.beats), "음표 더함");
    },
    rows: () => rows,
    note: (index: number): Note | undefined => data?.notes[index],
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (!data || drag || event.button !== 0) return;
    const found = hit(event);
    if (!found) return;
    canvas.focus({ preventScroll: true });
    // 터치로 처음 누른 것은 고르기만 한다.
    const wasSelected = found.index === selected;
    select(found.index);
    if (event.pointerType === "touch" && !wasSelected) return;
    const note = data.notes[found.index]!;
    drag = { pointer: event.pointerId, index: found.index, resize: found.resize, dx: at(event)[0] - note[0], from: note, notes: data.notes, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!data || !drag) {
      if (event.pointerType === "mouse") {
        const found = hit(event);
        canvas.style.cursor = found ? (found.resize ? "ew-resize" : "grab") : "";
      }
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    const [beat, row] = at(event);
    const [start, dur, pitch, vel] = drag.from;
    const snap = (v: number) => Math.round(v / STEP) * STEP;
    const next: Note = drag.resize
      ? [start, Math.min(Math.max(STEP, dur + snap(beat - drag.dx - start)), data.beats - start), pitch, vel]
      : clampNote([start + snap(beat - drag.dx - start), dur, rows[Math.max(0, Math.min(rows.length - 1, row))]!, vel], data.beats);
    const now = data.notes[drag.index]!;
    if (next.every((v, i) => v === now[i])) return;
    drag.moved = true;
    data.notes = data.notes.map((n, i) => (i === drag!.index ? next : n));
    events.select(drag.index);
    draw();
  });
  const release = (event: PointerEvent) => {
    if (!data || !drag || event.pointerId !== drag.pointer) return;
    const { index, from, notes, moved, resize } = drag;
    const next = data.notes[index]!;
    drag = undefined;
    data.notes = notes;
    if (moved && event.type === "pointerup" && next.some((v, i) => v !== from[i])) put(index, next, resize ? "음표 길이" : "음표 옮김");
    events.select(selected);
    layout();
    events.dragEnd();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];
      if (touch && hit(touch)?.index === selected && selected >= 0) event.preventDefault();
    },
    { passive: false },
  );
  canvas.addEventListener("dblclick", (event) => {
    const [beat, row, x] = at(event);
    const pitch = rows[row];
    if (!data || pitch === undefined || x < keys || beat < 0 || beat >= data.beats || hit(event)) return;
    api.add(Math.floor(beat * 2) / 2, pitch);
  });
  canvas.addEventListener("keydown", (event) => {
    if (!data || drag || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    const count = data.notes.length;
    if (key === "PageUp" || key === "PageDown" || (selected < 0 && key.startsWith("Arrow"))) {
      if (!count) return;
      const order = [...data.notes.keys()].sort((a, b) => data!.notes[a]![0] - data!.notes[b]![0] || data!.notes[b]![2] - data!.notes[a]![2]);
      const i = order.indexOf(selected);
      const next = order[i < 0 ? 0 : (i + (key === "PageUp" ? count - 1 : 1)) % count]!;
      select(next);
      api.reveal(next);
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      const step = key === "ArrowLeft" ? -STEP : STEP;
      api.nudge(event.shiftKey ? 0 : step, 0, event.shiftKey ? step : 0);
    } else if (key === "ArrowUp" || key === "ArrowDown") api.nudge(0, key === "ArrowUp" ? 1 : -1, 0);
    else if (key === "Delete" || key === "Backspace") api.remove();
    else if (key === "Enter") events.add();
    else return;
    event.preventDefault();
  });
  scroller.addEventListener("scroll", draw);
  new ResizeObserver(layout).observe(scroller);

  return api;
}
