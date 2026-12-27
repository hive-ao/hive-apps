/**
 * 재생 — 짧은 간격으로 앞쪽 음표만 AudioContext 시계에 예약한다. 화면 부품은 모른다.
 *
 * 곡 안의 시각과 AudioContext의 시각은 「마디(segment)」로 잇는다. 처음·위치 옮기기·구간 되풀이·
 * 곡 바꾸기마다 새 마디가 생기고, 지금 위치는 이미 시작한 마지막 마디에서 셈한다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { SongContent } from "../../core/song.js";
import { loadSamples, playVoice, type Samples, type Voice } from "./instruments.js";
import { createMix, type TrackSetting } from "./mix.js";
import { cueIndex, timeline, type Cue, type Span, type Timeline } from "./timeline.js";

const TICK_MS = 25;
const LOOKAHEAD = 0.3;
/** 누른 뒤 첫 음까지의 틈. */
const LEAD = 0.06;

export interface Position {
  playing: boolean;
  seconds: number;
  duration: number;
  sectionId?: string;
  /** 구간 안의 마디·박(1부터). */
  bar: number;
  beat: number;
}

export interface PlayerOptions {
  /** 음원 폴더 주소. */
  samplesUrl?: string;
  context?: AudioContext;
  onPosition?: (position: Position) => void;
  /** 음표를 예약할 때마다 — 시험이 시각을 본다. */
  onSchedule?: (cue: Cue, when: number) => void;
}

interface Segment {
  /** AudioContext 시각. */
  at: number;
  /** 그때의 곡 안 시각. */
  from: number;
  timeline: Timeline;
}

export function createPlayer(options: PlayerOptions = {}) {
  const samplesUrl = options.samplesUrl ?? "./samples/";
  let context = options.context;
  let mix: ReturnType<typeof createMix> | undefined;
  let samples: Samples = new Map();
  let current: Timeline = timeline({ title: "", bpm: 100, meter: [4, 4], key: { tonic: "C", mode: "major" }, tracks: [], sections: [] });
  let settings = new Map<string, TrackSetting>();
  /** 재생 중에 받은 새 판 — `boundary`(지금 판의 시각)에 닿으면 바꾼다. */
  let pending: { timeline: Timeline; boundary: number } | undefined;
  let loopId: string | undefined;
  let segments: Segment[] = [];
  let next = 0;
  let paused = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  const voices = new Set<Voice>();
  const stats = { scheduled: 0, late: 0, maxLateMs: 0 };

  const audio = () => {
    context ??= new AudioContext();
    if (!mix) {
      mix = createMix(context);
      for (const [id, setting] of settings) mix.set(id, setting);
    }
    return { context, mix };
  };

  const loopSpan = (line: Timeline): Span | undefined => line.spans.find((s) => s.id === loopId);

  const audible = (now: number): Segment | undefined => segments.findLast((s) => s.at <= now) ?? segments[0];

  function seconds(): number {
    if (!timer) return paused;
    const segment = audible(context!.currentTime)!;
    return Math.min(segment.from + Math.max(0, context!.currentTime - segment.at), segment.timeline.duration);
  }

  function position(): Position {
    const time = seconds();
    const line = (timer && audible(context!.currentTime)?.timeline) || current;
    const span = line.spans.find((s) => time < s.end - 1e-6) ?? line.spans.at(-1);
    const beats = span ? Math.max(0, time - span.start) / span.secondsPerBeat + 1e-6 : 0;
    return {
      playing: Boolean(timer),
      seconds: time,
      duration: line.duration,
      sectionId: span?.id,
      bar: Math.floor(beats / line.beatsPerBar) + 1,
      beat: Math.floor(beats % line.beatsPerBar) + 1,
    };
  }

  const emit = () => options.onPosition?.(position());

  function schedule(cue: Cue, when: number, limit: number): void {
    const { context, mix } = audio();
    const setting = settings.get(cue.trackId);
    if (!setting) return;
    const late = context.currentTime - when;
    stats.scheduled++;
    if (late > 0) {
      stats.late++;
      stats.maxLateMs = Math.max(stats.maxLateMs, late * 1000);
    }
    const note = { instrument: setting.instrument, pitch: cue.pitch, vel: cue.vel, dur: Math.min(cue.dur, limit - cue.time) };
    const voice = playVoice(context, mix.input(cue.trackId), samples, note, when, (v) => voices.delete(v));
    if (voice) voices.add(voice);
    options.onSchedule?.(cue, when);
  }

  function tick(): void {
    const now = context!.currentTime;
    for (;;) {
      const segment = segments.at(-1)!;
      const loop = loopSpan(current);
      let end = loop?.end ?? current.duration;
      if (pending && pending.boundary < end) end = pending.boundary;
      const horizon = segment.from + (now + LOOKAHEAD - segment.at);
      while (next < current.cues.length && current.cues[next]!.time < Math.min(horizon, end - 1e-6)) {
        const cue = current.cues[next++]!;
        schedule(cue, segment.at + (cue.time - segment.from), end);
      }
      if (horizon < end) break;
      const at = segment.at + (end - segment.from);
      if (pending) {
        // 구간 경계 — 새 판의 같은 구간(되풀이 중)이나 다음 구간으로 넘어간다.
        const old = current.spans;
        const index = old.findIndex((s) => Math.abs(s.end - end) < 1e-6);
        const target = loop && Math.abs(loop.end - end) < 1e-6 ? loopId : old[index + 1]?.id;
        current = pending.timeline;
        pending = undefined;
        const from = current.spans.find((s) => s.id === target)?.start ?? current.spans[index + 1]?.start ?? current.duration;
        segments.push({ at, from, timeline: current });
        next = cueIndex(current.cues, from);
      } else if (loop) {
        segments.push({ at, from: loop.start, timeline: current });
        next = cueIndex(current.cues, loop.start);
      } else break;
    }
    // 지난 마디는 버린다.
    while (segments.length > 1 && segments[1]!.at <= now) segments.shift();
    const last = segments.at(-1)!;
    if (!loopSpan(current) && !pending && last.from + (now - last.at) >= current.duration) {
      halt();
      paused = 0;
    }
    emit();
  }

  function halt(): void {
    generation++;
    clearInterval(timer);
    timer = undefined;
    segments = [];
    for (const voice of voices) voice.kill(context!.currentTime);
    voices.clear();
    if (pending) {
      current = pending.timeline;
      pending = undefined;
    }
  }

  function startAt(time: number): void {
    const loop = loopSpan(current);
    const from = loop && (time < loop.start || time >= loop.end - 1e-6) ? loop.start : time;
    segments = [{ at: context!.currentTime + LEAD, from, timeline: current }];
    next = cueIndex(current.cues, from);
    timer = setInterval(tick, TICK_MS);
    tick();
  }

  function restart(time: number): void {
    halt();
    startAt(time);
  }

  return {
    /** 곡을 싣는다. 재생 중이면 다음 구간 경계에서 새 판으로 넘어간다. */
    async load(song: SongContent): Promise<void> {
      const { context, mix } = audio();
      const loaded = await loadSamples(context, samplesUrl, song.tracks.map((t) => t.instrument));
      samples = new Map([...samples, ...loaded]);
      settings = new Map(song.tracks.map(({ id, instrument, volume, muted }) => [id, { instrument, volume, muted }]));
      for (const [id, setting] of settings) mix.set(id, setting);
      const line = timeline(song);
      if (!timer) {
        current = line;
        paused = Math.min(paused, line.duration);
      } else {
        // 이미 예약한 곳 뒤의 첫 구간 경계.
        const segment = segments.at(-1)!;
        const reached = segment.from + Math.max(0, context.currentTime + LOOKAHEAD - segment.at);
        const span = current.spans.find((s) => reached < s.end);
        pending = { timeline: line, boundary: span?.end ?? current.duration };
      }
      emit();
    },

    /** 사람이 누른 그 처리 안에서 부른다 — resume()을 어떤 await보다 먼저 부른다(자동 재생 제한). */
    async play(): Promise<void> {
      const { context } = audio();
      const mine = generation;
      await context.resume();
      // 그사이 멈췄거나 이미 돌고 있으면 그대로 둔다.
      if (timer || mine !== generation) return;
      startAt(paused >= current.duration ? 0 : paused);
    },

    /** 멈춤 — 위치를 지킨다. */
    pause(): void {
      paused = seconds();
      if (context) halt();
      emit();
    },

    /** 멈추고 처음으로. */
    stop(): void {
      if (context) halt();
      paused = loopSpan(current)?.start ?? 0;
      emit();
    },

    seek(time: number): void {
      const to = Math.max(0, Math.min(time, current.duration));
      if (timer) restart(to);
      else {
        generation++;
        paused = to;
        emit();
      }
    },

    /** 되풀이할 구간. `null`이면 끈다. */
    setLoop(sectionId: string | null): void {
      const at = seconds();
      loopId = sectionId ?? undefined;
      const loop = loopSpan(current);
      if (timer) restart(at);
      else {
        if (loop && (at < loop.start || at >= loop.end)) paused = loop.start;
        emit();
      }
    },

    /** 듣는 동안만의 음소거·음량·악기. 곡을 다시 실으면 곡의 값으로 돌아간다. */
    async setTrack(trackId: string, change: Partial<TrackSetting>): Promise<void> {
      const setting = settings.get(trackId);
      if (!setting) return;
      if (change.instrument && change.instrument !== setting.instrument) {
        const loaded = await loadSamples(audio().context, samplesUrl, [change.instrument]);
        samples = new Map([...samples, ...loaded]);
      }
      Object.assign(setting, change);
      mix?.set(trackId, setting);
    },

    position,
    stats: () => ({ ...stats }),
    /** 다 섞인 소리를 내는 노드 — 재기·시각화에 쓴다. */
    output: () => audio().mix.output,
    context: () => audio().context,
  };
}

export type Player = ReturnType<typeof createPlayer>;
