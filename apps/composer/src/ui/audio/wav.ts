/**
 * WAV — 재생과 같은 악기·섞는 길을 OfflineAudioContext로 돌린다. 44.1kHz·16비트·스테레오.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { SongContent } from "../../core/song.js";
import { loadSamples, playVoice, voiceSeconds } from "./instruments.js";
import { createMix } from "./mix.js";
import { timeline } from "./timeline.js";

const RATE = 44100;

/** 길이는 곡 길이와 마지막 울림이 끝나는 때 가운데 늦은 쪽이다. */
export async function renderWav(song: SongContent, samplesUrl = "./samples/"): Promise<Blob> {
  const { cues, duration } = timeline(song);
  const tracks = new Map(song.tracks.map((t) => [t.id, t]));
  const decoder = new OfflineAudioContext(2, 1, RATE);
  const samples = await loadSamples(decoder, samplesUrl, song.tracks.map((t) => t.instrument));

  const notes = cues.flatMap((cue) => {
    const track = tracks.get(cue.trackId);
    if (!track || track.muted) return [];
    return [{ ...cue, instrument: track.instrument }];
  });
  const end = notes.reduce((max, n) => Math.max(max, n.time + voiceSeconds(samples, n.instrument, n.pitch, n.vel, n.dur)), duration);

  const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(end * RATE)), RATE);
  const mix = createMix(context);
  for (const track of song.tracks) mix.set(track.id, track);
  for (const note of notes) playVoice(context, mix.input(note.trackId), samples, note, note.time, () => {});
  return encodeWav(await context.startRendering());
}

function encodeWav(buffer: AudioBuffer): Blob {
  const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
  const size = buffer.length * 4;
  const view = new DataView(new ArrayBuffer(44 + size));
  const ascii = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, size, true);
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < 2; c++) {
      const v = Math.max(-1, Math.min(1, channels[c]![i]!));
      view.setInt16(44 + i * 4 + c * 2, Math.round(v * 32767), true);
    }
  }
  return new Blob([view], { type: "audio/wav" });
}
