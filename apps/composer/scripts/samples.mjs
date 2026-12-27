#!/usr/bin/env node
/**
 * 악기 음원을 다시 만든다 — VCSL(CC0 1.0)의 고정한 커밋에서 고른 파일만 받아 앞 무음을 떼고, 길이를 줄이고,
 * 크기를 맞춰 `samples/*.mp3`, `samples/LICENSE.md`, `src/ui/audio/bank.ts`를 쓴다. ffmpeg이 있어야 한다.
 *
 * 사용법: node scripts/samples.mjs
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'https://github.com/sgossner/VCSL';
const COMMIT = '7f9e4b50cf48d03092cbcb8091c77bc67cd81409';
const RAW = `https://raw.githubusercontent.com/sgossner/VCSL/${COMMIT}/`;
const RATE = 44100;
const FADE = 0.3;

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'samples');

const PITCH = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
/** `A#2` → MIDI 46 (C4=60). */
const midi = (name) => {
  const [, tone, octave] = name.match(/^([A-G]#?)(-?\d)$/);
  return (Number(octave) + 1) * 12 + PITCH[tone];
};

/** 음 하나: { inst, key(MIDI 높이나 타악기 번호), vel(이 세기까지), path, seconds, shift(반음) } */
const picks = [];
const pick = (inst, key, vel, path, seconds, shift = 0) => picks.push({ inst, key, vel, path, seconds, shift });

const PIANO = 'Chordophones/Zithers/Grand Piano, Steinway B/NoSus/';
const pianoNotes = ['A#0', ...[1, 2, 3, 4, 5, 6, 7].flatMap((o) => [`C${o}`, `E${o}`, `G#${o}`])];
for (const note of pianoNotes) {
  const key = midi(note);
  const seconds = key < 48 ? 6 : key < 72 ? 4.5 : 3;
  pick('piano', key, 80, `${PIANO}JHPiano_NoSus_Close_${note}_vl2_rr1.wav`, seconds);
  pick('piano', key, 127, `${PIANO}JHPiano_NoSus_Close_${note}_vl4_rr1.wav`, seconds);
}

const VIBES = 'Idiophones/Struck Idiophones/Vibraphone/Soft Mallets/';
for (const note of ['F2', 'A2', 'C3', 'E3', 'G3', 'B3', 'D4', 'F4', 'A4', 'C5', 'E5']) {
  // 이 악기의 파일 이름은 실제 음보다 한 옥타브 낮게 적혀 있다. C3·E3의 여린 음은 두 번째 녹음만 있다.
  const rr = note === 'C3' || note === 'E3' ? 'rr2' : 'rr1';
  pick('vibraphone', midi(note) + 12, 80, `${VIBES}Vibes_soft_${note}_v1_${rr}_Main.wav`, 5);
  pick('vibraphone', midi(note) + 12, 127, `${VIBES}Vibes_soft_${note}_v2_rr1_Main.wav`, 5);
}

const HARP = 'Chordophones/Composite Chordophones/Concert Harp/';
for (const file of [
  'E1_f1', 'G1_mp1', 'B1_mf1', 'D2_mf1', 'F2_mf1', 'A2_mf1', 'C3_mf3', 'E3_mf1', 'G3_mf1', 'B3_mf1', 'D4_mf1', 'F4_mf1',
  'A4_mf1', 'C5_mf1', 'E5_mf1', 'G5_mf1', 'B5_mf1', 'D6_mf1', 'F6_mf1', 'A6_mf1', 'B6_mf1', 'D7_f1', 'F7_f1',
]) {
  const key = midi(file.split('_')[0]);
  pick('harp', key, 127, `${HARP}KSHarp_${file}.wav`, key < 48 ? 5 : 3.5);
}

const PERC = 'Membranophones/Struck Membranophones/';
const HAT = 'Idiophones/Struck Idiophones/Hi-Hat Cymbal/';
const CYMBAL = 'Idiophones/Struck Idiophones/Suspended Cymbal 1/';
pick('drums', 36, 90, `${PERC}Bass Drum 2/bassdrum_hit_mf1.wav`, 1.2);
pick('drums', 36, 127, `${PERC}Bass Drum 2/bassdrum_hit_f.wav`, 1.2);
pick('drums', 37, 127, `${PERC}Snare Drum, Modern 1/Snare2_stick_v1_rr1_Mid.wav`, 0.6);
pick('drums', 38, 90, `${PERC}Snare Drum, Modern 1/Snare2_HitSN_v5_rr1_Mid.wav`, 1);
pick('drums', 38, 127, `${PERC}Snare Drum, Modern 1/Snare2_HitSN_v9_rr1_Mid.wav`, 1);
pick('drums', 41, 127, `${PERC}Tom 2/Stick/TomL_HitS_v3_rr1_Mid.wav`, 1.5);
pick('drums', 45, 127, `${PERC}Tom 2/Stick/TomL_HitS_v3_rr2_Mid.wav`, 1.5, 3);
pick('drums', 48, 127, `${PERC}Tom 1/Stick/TomH_HitS_v3_rr1_Mid.wav`, 1.5);
pick('drums', 42, 127, `${HAT}HiHat_HitC_v3_rr1_Mid.wav`, 0.6);
pick('drums', 44, 127, `${HAT}HiHat_Close_rr1_Mid.wav`, 0.6);
pick('drums', 46, 127, `${HAT}HiHat_HitO_rr1_Mid.wav`, 1.8);
pick('drums', 49, 127, `${CYMBAL}susCymb1_hit_f1.wav`, 4);
pick('drums', 51, 127, `${CYMBAL}susCymb1_hit_stick_mp1.wav`, 2.5);

function ffmpeg(args, input) {
  const r = spawnSync('ffmpeg', ['-v', 'error', ...args], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg 실패: ${r.error?.message ?? String(r.stderr)}`);
  return r.stdout;
}

async function convert({ path, seconds }, target) {
  const res = await fetch(RAW + path.split('/').map(encodeURIComponent).join('/'));
  if (!res.ok) throw new Error(`${res.status} ${path}`);
  const raw = ffmpeg(['-i', 'pipe:0', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], Buffer.from(await res.arrayBuffer()));
  const pcm = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

  const peak = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const first = Math.max(0, pcm.findIndex((v) => Math.abs(v) > peak * 0.02));
  const start = Math.max(0, first - (first % 2) - RATE * 0.002 * 2);
  const cut = pcm.slice(start, start + Math.round(seconds * RATE) * 2);
  const frames = cut.length / 2;
  const fade = Math.min(frames, FADE * RATE);
  for (let i = 0; i < cut.length; i++) {
    const left = frames - Math.floor(i / 2);
    cut[i] *= (0.7 / peak) * Math.min(1, left / fade);
  }
  ffmpeg(
    ['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '96k', '-map_metadata', '-1', '-y', target],
    Buffer.from(cut.buffer),
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const bank = {};
let bytes = 0;
const queue = picks.map((p) => ({ ...p, file: `${p.inst}-${p.key}-${p.vel}.mp3` }));
const rows = [...queue];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) await convert(p, join(out, p.file));
  }),
);
for (const p of rows) {
  (bank[p.inst] ??= []).push([p.key, p.vel, p.file, p.shift]);
  bytes += statSync(join(out, p.file)).size;
}

writeFileSync(
  join(out, 'LICENSE.md'),
  `# 악기 음원의 출처와 이용 조건

- 출처: [VCSL — Versilian Community Sample Library](${REPO})
- 커밋: \`${COMMIT}\`
- 이용 조건: CC0 1.0 Universal(퍼블릭 도메인 헌정). 원문: ${REPO}/blob/${COMMIT}/LICENSE
- 손본 것: 앞 무음 제거, 길이 자르기와 끝 페이드, 최대 크기 맞춤, 96kbps 스테레오 mp3. \`scripts/samples.mjs\`가 다시 만든다.

| 파일 | 원본 |
|---|---|
${rows.map((p) => `| \`${p.file}\` | \`${p.path}\` |`).join('\n')}
`,
);

writeFileSync(
  join(root, 'src', 'ui', 'audio', 'bank.ts'),
  `/**
 * 음원 목록 — \`scripts/samples.mjs\`가 만든다. 손으로 고치지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */

/** [MIDI 높이(드럼은 타악기 번호), 이 세기까지, 파일, 늘 올려 내는 반음] */
export type Zone = [key: number, maxVel: number, file: string, shift: number];

export const BANK: Record<string, Zone[]> = {
${Object.entries(bank)
  .map(([inst, zones]) => `  ${inst}: [\n${zones.map((z) => `    ${JSON.stringify(z)},`).join('\n')}\n  ],`)
  .join('\n')}
};
`,
);
console.log(`음원 ${rows.length}개, ${(bytes / 1024 / 1024).toFixed(2)}MB`);
