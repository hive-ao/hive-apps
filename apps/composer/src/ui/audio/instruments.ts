/**
 * 악기 — 음표 하나를 소리 노드로 만든다. 재생과 WAV 렌더가 같은 것을 쓴다.
 * 피아노·비브라폰·하프·드럼은 음원, 베이스·패드·리드는 합성이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { BANK, type Zone } from "./bank.js";

interface Sample {
  buffer: AudioBuffer;
  /** 인코더가 붙인 앞 무음을 건너뛰는 자리(초). */
  offset: number;
}

export type Samples = Map<string, Sample>;

/** 음을 뗀 뒤 사그라드는 시간(초). */
const RELEASE: Record<string, number> = { piano: 0.3, vibraphone: 0.6, harp: 1.2 };

interface Synth {
  waves: { type: OscillatorType; detune: number; octave: number; level: number }[];
  cutoff: number;
  attack: number;
  release: number;
  level: number;
}

const SYNTHS: Record<string, Synth> = {
  bass: {
    waves: [
      { type: "sawtooth", detune: 0, octave: 0, level: 0.5 },
      { type: "sine", detune: 0, octave: 0, level: 1 },
    ],
    cutoff: 700,
    attack: 0.008,
    release: 0.12,
    level: 0.35,
  },
  pad: {
    waves: [
      { type: "sawtooth", detune: -9, octave: 0, level: 0.5 },
      { type: "sawtooth", detune: 9, octave: 0, level: 0.5 },
      { type: "triangle", detune: 0, octave: -1, level: 0.5 },
    ],
    cutoff: 1600,
    attack: 0.25,
    release: 0.8,
    level: 0.16,
  },
  lead: {
    waves: [
      { type: "square", detune: 0, octave: 0, level: 0.5 },
      { type: "sawtooth", detune: 6, octave: 0, level: 0.5 },
    ],
    cutoff: 3200,
    attack: 0.02,
    release: 0.15,
    level: 0.18,
  },
};

const cache = new Map<string, Promise<Sample>>();

async function fetchSample(context: BaseAudioContext, url: string): Promise<Sample> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`음원을 받지 못했다(${response.status}): ${url}`);
  const buffer = await context.decodeAudioData(await response.arrayBuffer());
  const data = buffer.getChannelData(0);
  const peak = data.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  const first = data.findIndex((v) => Math.abs(v) > peak * 0.02);
  return { buffer, offset: Math.max(0, first / buffer.sampleRate - 0.002) };
}

/** 악기들이 쓰는 음원을 받아 푼다. 한 번 받은 것은 다시 받지 않는다. */
export async function loadSamples(context: BaseAudioContext, baseUrl: string, instruments: Iterable<string>): Promise<Samples> {
  const files = [...new Set([...instruments].flatMap((id) => (BANK[id] ?? []).map((zone) => zone[2])))];
  const samples: Samples = new Map();
  await Promise.all(
    files.map(async (file) => {
      const url = new URL(file, new URL(baseUrl, location.href)).href;
      let pending = cache.get(url);
      if (!pending) {
        pending = fetchSample(context, url);
        cache.set(url, pending);
        pending.catch(() => cache.delete(url));
      }
      samples.set(file, await pending);
    }),
  );
  return samples;
}

/** 세기에 맞는 층에서 가장 가까운 음. 드럼은 번호가 같은 것만 쓴다. */
function zoneFor(instrument: string, pitch: number, vel: number): Zone | undefined {
  const zones = BANK[instrument]!;
  const near = instrument === "drums" ? zones.filter((z) => z[0] === pitch) : zones;
  const layers = near.filter((z) => vel <= z[1]);
  return (layers.length ? layers : near).reduce<Zone | undefined>((best, z) => {
    if (!best) return z;
    const gap = Math.abs(z[0] - pitch) - Math.abs(best[0] - pitch);
    // 거리가 같으면 여린 층을 먼저 고른다.
    return gap < 0 || (gap === 0 && z[1] < best[1]) ? z : best;
  }, undefined);
}

const rateFor = (instrument: string, zone: Zone, pitch: number) =>
  2 ** (((instrument === "drums" ? 0 : pitch - zone[0]) + zone[3]) / 12);

/** 그 음의 소리가 다 사그라지는 때 — 시작부터 센 초. */
export function voiceSeconds(samples: Samples, instrument: string, pitch: number, vel: number, dur: number): number {
  const synth = SYNTHS[instrument];
  if (synth) return Math.max(dur, synth.attack) + synth.release;
  const zone = zoneFor(instrument, pitch, vel);
  if (!zone) return 0;
  const sample = samples.get(zone[2])!;
  const length = (sample.buffer.duration - sample.offset) / rateFor(instrument, zone, pitch);
  return instrument === "drums" ? length : Math.min(length, dur + RELEASE[instrument]!);
}

export interface Voice {
  /** 바로 끊는다(멈춤·위치 옮기기). */
  kill(at: number): void;
}

export function playVoice(
  context: BaseAudioContext,
  destination: AudioNode,
  samples: Samples,
  note: { instrument: string; pitch: number; vel: number; dur: number },
  when: number,
  ended: (voice: Voice) => void,
): Voice | undefined {
  const { instrument, pitch, vel, dur } = note;
  const loudness = (vel / 127) ** 1.6;
  const end = when + voiceSeconds(samples, instrument, pitch, vel, dur);
  const envelope = context.createGain();
  const cut = context.createGain();
  envelope.connect(cut).connect(destination);
  const sources: AudioScheduledSourceNode[] = [];
  const synth = SYNTHS[instrument];

  if (synth) {
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = synth.cutoff;
    filter.connect(envelope);
    for (const wave of synth.waves) {
      const osc = context.createOscillator();
      const level = context.createGain();
      osc.type = wave.type;
      osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12 + wave.octave);
      osc.detune.value = wave.detune;
      level.gain.value = wave.level;
      osc.connect(level).connect(filter);
      osc.start(when);
      sources.push(osc);
    }
    const peak = synth.level * loudness;
    envelope.gain.setValueAtTime(0, when);
    envelope.gain.linearRampToValueAtTime(peak, when + synth.attack);
    envelope.gain.setValueAtTime(peak, Math.max(when + dur, when + synth.attack));
    envelope.gain.linearRampToValueAtTime(0, end);
  } else {
    const zone = zoneFor(instrument, pitch, vel);
    if (!zone) return undefined;
    const sample = samples.get(zone[2])!;
    const source = context.createBufferSource();
    source.buffer = sample.buffer;
    source.playbackRate.value = rateFor(instrument, zone, pitch);
    source.connect(envelope);
    envelope.gain.setValueAtTime(loudness, when);
    if (instrument !== "drums") {
      envelope.gain.setValueAtTime(loudness, when + dur);
      envelope.gain.exponentialRampToValueAtTime(loudness * 0.001, when + dur + RELEASE[instrument]!);
    }
    source.start(when, sample.offset);
    sources.push(source);
  }

  const voice: Voice = {
    kill(at) {
      cut.gain.setTargetAtTime(0, at, 0.005);
      for (const source of sources) source.stop(at + 0.04);
    },
  };
  for (const source of sources) source.stop(end);
  sources.at(-1)!.addEventListener("ended", () => {
    cut.disconnect();
    ended(voice);
  });
  return voice;
}
