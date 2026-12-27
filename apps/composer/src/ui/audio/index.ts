/**
 * 소리 — 재생 엔진과 WAV. 화면은 여기만 부른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
export type { TrackSetting } from "./mix.js";
export { createPlayer, type Player, type PlayerOptions, type Position } from "./player.js";
export { renderWav } from "./wav.js";
