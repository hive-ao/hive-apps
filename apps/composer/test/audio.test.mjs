/**
 * 재생 엔진·악기·WAV — 릴리스 묶음이 내는 화면 서버와 음원으로, 설치된 Chrome에서 돌린다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { startApp } from './harness.mjs';

const RATE = 44100;
let app, browser, page;
const errors = [];

before(async () => {
  app = await startApp('http://127.0.0.1');
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL('../src/ui/audio/index.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'audio',
    target: 'es2022',
  });
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${app.port}/`);
  await page.addScriptTag({ content: bundled.outputFiles[0].text });
});

after(async () => {
  await browser?.close();
  app?.stop();
});

const track = (id, instrument, extra = {}) => ({
  id,
  name: id,
  role: instrument === 'drums' ? 'drums' : 'melody',
  instrument,
  volume: 0.8,
  muted: false,
  ...extra,
});
const song = (tracks, sections, bpm = 240) => ({
  title: '시험',
  bpm,
  meter: [4, 4],
  key: { tonic: 'C', mode: 'major' },
  tracks,
  sections,
});
const section = (id, notes, extra = {}) => ({ id, name: id, bars: 1, notes, ...extra });

/** WAV를 만들어 머리말과 소리 크기를 다시 읽는다. */
const render = (s) =>
  page.evaluate(async (s) => {
    const bytes = new Uint8Array(await (await audio.renderWav(s)).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const text = (at) => String.fromCharCode(...bytes.slice(at, at + 4));
    const frames = view.getUint32(40, true) / 4;
    let sum = 0;
    let first = -1;
    let hash = 0;
    for (let i = 0; i < frames * 2; i++) {
      const v = view.getInt16(44 + i * 2, true) / 32768;
      sum += v * v;
      hash = (Math.imul(hash, 31) + view.getInt16(44 + i * 2, true)) | 0;
      if (first < 0 && Math.abs(v) > 0.003) first = Math.floor(i / 2);
    }
    return {
      head: [text(0), text(8), text(36)],
      channels: view.getUint16(22, true),
      rate: view.getUint32(24, true),
      bits: view.getUint16(34, true),
      frames,
      size: bytes.length,
      rms: Math.sqrt(sum / (frames * 2)),
      first,
      hash,
    };
  }, s);

test('WAV는 44.1kHz·16비트·스테레오이고 길이가 곡과 마지막 울림에 맞는다', async () => {
  // 1초 곡의 끝에서 끝나는 피아노 음 — 울림 0.3초가 더 붙는다.
  const wav = await render(song([track('p', 'piano')], [section('a', { p: [[0, 4, 60, 100]] })]));
  assert.deepEqual(wav.head, ['RIFF', 'WAVE', 'data']);
  assert.deepEqual([wav.channels, wav.rate, wav.bits], [2, RATE, 16]);
  assert.equal(wav.size, 44 + wav.frames * 4);
  assert.ok(Math.abs(wav.frames / RATE - 1.3) < 0.01, `${wav.frames / RATE}초`);
  assert.ok(wav.rms > 0.005, `RMS ${wav.rms}`);
});

test('음소거한 트랙은 WAV에 안 들어간다', async () => {
  const piano = [[0, 1, 60, 100]];
  const drums = [[2, 1, 38, 120]];
  const alone = await render(song([track('p', 'piano')], [section('a', { p: piano })]));
  const both = (muted) => render(song([track('p', 'piano'), track('d', 'drums', { muted })], [section('a', { p: piano, d: drums })]));
  assert.equal((await both(true)).hash, alone.hash);
  assert.notEqual((await both(false)).hash, alone.hash);
});

test('악기마다 음역의 낮은·가운데·높은 음이, 드럼은 모든 타악기가 소리를 낸다', async () => {
  const cases = {
    piano: [21, 64, 108],
    vibraphone: [53, 71, 89],
    harp: [24, 64, 103],
    bass: [28, 47, 67],
    pad: [36, 66, 96],
    lead: [48, 72, 96],
    drums: [36, 37, 38, 41, 42, 44, 45, 46, 48, 49, 51],
  };
  for (const [instrument, pitches] of Object.entries(cases)) {
    for (const pitch of pitches) {
      for (const vel of [50, 110]) {
        const wav = await render(song([track('t', instrument)], [section('a', { t: [[0, 2, pitch, vel]] })]));
        assert.ok(wav.rms > 0.0005, `${instrument} ${pitch} 세기 ${vel}: RMS ${wav.rms}`);
      }
    }
  }
});

test('빠르기가 다른 구간 경계에서 음표 시각이 맞는다', async () => {
  // 첫 구간 240bpm(1초), 둘째 120bpm(2초) — 둘째 구간의 첫 북은 1.0초에 난다.
  const sections = [section('a', {}), section('b', { d: [[0, 1, 38, 120]] }, { bpm: 120 })];
  const wav = await render(song([track('d', 'drums')], sections));
  assert.ok(Math.abs(wav.first / RATE - 1) < 0.03, `${wav.first / RATE}초`);
});

/** 재생하며 예약한 시각을 첫 음 기준으로 모은다. */
const play = (s, { loop, ms, then }) =>
  page.evaluate(
    async ({ s, loop, ms, then }) => {
      const scheduled = [];
      const player = audio.createPlayer({ onSchedule: (cue, when) => scheduled.push({ pitch: cue.pitch, when }) });
      await player.load(s);
      if (loop) player.setLoop(loop);
      await player.play();
      const wait = (t) => new Promise((done) => setTimeout(done, t));
      if (then) {
        await wait(200);
        await player.load(then);
      }
      await wait(ms);
      const position = player.position();
      const stats = player.stats();
      player.stop();
      const t0 = scheduled[0]?.when;
      const context = player.context();
      await context.close();
      return { notes: scheduled.map((n) => [n.pitch, Math.round((n.when - t0) * 1000) / 1000]), position, stats };
    },
    { s, loop, ms, then },
  );

const twoSections = () =>
  song(
    [track('p', 'piano')],
    [
      section('a', { p: [[0, 1, 60, 90], [2, 1, 62, 90]] }),
      section('b', { p: [[0, 1, 64, 90], [1, 1, 65, 90]] }, { bpm: 120 }),
    ],
  );

test('재생은 구간 빠르기를 따라 예약하고 끝나면 처음으로 돌아간다', async () => {
  const { notes, position, stats } = await play(twoSections(), { ms: 3600 });
  assert.deepEqual(notes, [[60, 0], [62, 0.5], [64, 1], [65, 1.5]]);
  assert.equal(stats.late, 0);
  assert.equal(position.playing, false);
  assert.equal(position.seconds, 0);
});

test('구간 되풀이는 그 구간만 돈다', async () => {
  const { notes, position } = await play(twoSections(), { loop: 'b', ms: 4300 });
  assert.ok(notes.length >= 5, JSON.stringify(notes));
  notes.forEach(([pitch, when], i) => assert.deepEqual([pitch, when], [i % 2 ? 65 : 64, Math.floor(i / 2) * 2 + (i % 2) * 0.5]));
  assert.equal(position.sectionId, 'b');
  assert.equal(position.playing, true);
});

test('재생 중 새 판은 다음 구간 경계에서 넘어간다', async () => {
  const changed = twoSections();
  changed.sections[0].notes.p = [[0, 1, 48, 90], [2, 1, 50, 90]];
  changed.sections[1].notes.p = [[0, 1, 72, 90]];
  const { notes } = await play(twoSections(), { ms: 1500, then: changed });
  assert.deepEqual(notes, [[60, 0], [62, 0.5], [72, 1]]);
});

test('멈춤은 위치를 지키고, 옮기기와 처음으로가 된다', async () => {
  const seen = await page.evaluate(async (s) => {
    const player = audio.createPlayer();
    await player.load(s);
    await player.play();
    await new Promise((done) => setTimeout(done, 500));
    player.pause();
    const paused = player.position();
    player.seek(2);
    const moved = player.position();
    player.stop();
    const stopped = player.position();
    await player.context().close();
    return { paused, moved, stopped };
  }, twoSections());
  assert.ok(seen.paused.seconds > 0.2 && seen.paused.seconds < 0.8, JSON.stringify(seen.paused));
  assert.equal(seen.paused.playing, false);
  assert.deepEqual([seen.moved.seconds, seen.moved.sectionId, seen.moved.bar, seen.moved.beat], [2, 'b', 1, 3]);
  assert.equal(seen.stopped.seconds, 0);
});

test('음표 2,000개 곡을 재생하는 동안 늦은 예약이 없다', async (t) => {
  const instruments = ['piano', 'vibraphone', 'bass', 'pad'];
  const notes = Object.fromEntries(instruments.map((id, n) => [id, Array.from({ length: 500 }, (_, i) => [i * 0.25, 0.25, 55 + n * 3 + (i % 8), 80])]));
  const s = song(instruments.map((id) => track(id, id, { volume: 0.3 })), [section('a', notes, { bars: 32 })]);
  const { stats, position } = await play(s, { ms: 33_000 });
  t.diagnostic(`예약 ${stats.scheduled}, 늦은 예약 ${stats.late}, 가장 늦은 정도 ${stats.maxLateMs.toFixed(1)}ms`);
  assert.equal(stats.scheduled, 2000);
  assert.equal(stats.late, 0);
  assert.equal(position.playing, false);
});

test('음원은 8MB 안쪽이고 묶음에 실리며, 정해 둔 이름만 낸다', async () => {
  const dir = join(app.dir, 'ui', 'samples');
  const files = readdirSync(dir);
  const total = files.reduce((sum, f) => sum + statSync(join(dir, f)).size, 0);
  assert.ok(files.includes('LICENSE.md'));
  assert.ok(total < 8 * 1024 * 1024, `${total}`);
  const at = async (path) => (await fetch(`http://127.0.0.1:${app.port}${path}`)).status;
  assert.equal(await at(`/samples/${files.find((f) => f.endsWith('.mp3'))}`), 200);
  assert.equal(await at('/samples/LICENSE.md'), 404);
  assert.equal(await at('/samples/nope-1-1.mp3'), 404);
  assert.deepEqual(errors, []);
});
