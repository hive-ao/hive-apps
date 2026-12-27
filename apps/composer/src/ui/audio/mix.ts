/**
 * 트랙 음량을 모아 내보내는 길 — 트랙 게인 → 전체 게인 → 압축기(넘침 막기) → 출력.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { Track } from "../../core/song.js";

export type TrackSetting = Pick<Track, "instrument" | "volume" | "muted">;

export function createMix(context: BaseAudioContext) {
  const master = context.createGain();
  const limiter = context.createDynamicsCompressor();
  master.gain.value = 0.8;
  limiter.threshold.value = -6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  master.connect(limiter).connect(context.destination);
  const tracks = new Map<string, GainNode>();

  return {
    /** 다 섞인 소리 — 재는 노드를 붙일 때 쓴다. */
    output: limiter as AudioNode,
    input(trackId: string): GainNode {
      let gain = tracks.get(trackId);
      if (!gain) {
        gain = context.createGain();
        gain.connect(master);
        tracks.set(trackId, gain);
      }
      return gain;
    },
    set(trackId: string, { volume, muted }: TrackSetting): void {
      this.input(trackId).gain.value = muted ? 0 : volume;
    },
  };
}
