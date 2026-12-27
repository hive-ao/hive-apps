/**
 * 곡 형식·검사·판 저장·MIDI 시험. core를 esbuild로 묶어 직접 부른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let dir, core;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'composer-core-'));
  const outfile = join(dir, 'core.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../src/core/index.ts', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  core = await import(pathToFileURL(outfile).href);
});

after(() => rmSync(dir, { recursive: true, force: true }));

const tracks = [
  { id: 'mel', name: '멜로디', role: 'melody' },
  { id: 'chd', name: '코드', role: 'chords' },
  { id: 'drm', name: '드럼', role: 'drums' },
];

/** 4마디 구간 하나 — 마디마다 다른 음이라 되풀이에 걸리지 않는다. */
const section = (id, pitches, extra = {}) => ({
  id,
  name: id,
  bars: 4,
  notes: {
    mel: pitches.map((p, i) => [i * 4, 4, p, 90]),
    drm: [[0, 0.5, 36, 100], [1, 0.5, 38, 90]],
  },
  ...extra,
});

const major = () => ({ title: '장조', tracks, sections: [section('a', [60, 62, 64, 65]), section('b', [67, 69, 71, 72])] });
const minor = () => ({
  title: '단조',
  key: { tonic: 'A', mode: 'minor' },
  tracks,
  // 자연(F·G)과 올린 6·7음(F#·G#)을 모두 쓴다.
  sections: [section('a', [69, 71, 72, 74]), section('b', [77, 79, 78, 80])],
});

const check = (content) => core.checkSong(core.parseContent(content));
const rules = (content) => check(content).findings.map((f) => f.rule);

test('바른 장조·단조 곡에서는 아무것도 안 잡힌다', () => {
  for (const content of [major(), minor()]) {
    assert.deepEqual(check(content), { passed: true, errors: 0, warnings: 0, findings: [] });
  }
});

test('틀린 것을 하나씩 넣으면 그 규칙만 구간·트랙·마디·박을 짚어 잡는다', () => {
  const cases = [
    ['scale', (s) => s.sections[1].notes.mel.push([5, 1, 61, 90]), { section_id: 'b', track_id: 'mel', bar: 2, beat: 2 }],
    ['overflow', (s) => (s.sections[0].notes.mel[3] = [12, 5, 65, 90]), { section_id: 'a', track_id: 'mel', bar: 4, beat: 1 }],
    ['overflow', (s) => s.sections[0].notes.chd = [[-1, 1, 60, 90]], { section_id: 'a', track_id: 'chd', bar: 0, beat: 4 }],
    ['range', (s) => (s.sections[0].notes.mel[0] = [0, 4, 120, 90]), { section_id: 'a', track_id: 'mel', bar: 1, beat: 1 }],
    ['range', (s) => s.sections[0].notes.drm.push([2, 0.5, 60, 90]), { section_id: 'a', track_id: 'drm', bar: 1, beat: 3 }],
    ['empty', (s) => s.sections.push({ id: 'c', bars: 2 }), { section_id: 'c' }],
  ];
  for (const [rule, spoil, where] of cases) {
    const content = structuredClone(major());
    spoil(content);
    const result = check(content);
    assert.deepEqual(result.findings.map((f) => f.rule), [rule], rule);
    assert.equal(result.passed, false);
    for (const [key, value] of Object.entries(where)) assert.equal(result.findings[0][key], value, `${rule}.${key}`);
  }
});

test('조 이탈 글은 화면과 같은 한국어 조 이름으로 적는다', () => {
  const content = major();
  content.sections[0].notes.mel[0] = [0, 4, 61, 90];
  assert.equal(check(content).findings[0].text, 'a · 멜로디 · 1마디 1박: C#4은 다장조 음계에 없다(일부러 쓴 음이면 borrowed에 1을 적는다)');
});

test('borrowed에 적은 음은 안 잡힌다', () => {
  const content = major();
  content.sections[0].notes.mel[0] = [0, 4, 61, 90];
  assert.deepEqual(rules(content), ['scale']);
  content.sections[0].borrowed = [1];
  assert.deepEqual(rules(content), []);
});

test('구간의 조가 곡의 조를 이긴다', () => {
  const content = major();
  content.sections[0].key = { tonic: 'D', mode: 'major' };
  assert.ok(check(content).findings.every((f) => f.section_id === 'a' && f.rule === 'scale'));
  assert.ok(!check(content).passed);
});

test('멜로디의 같은 마디가 4번을 넘으면 주의, 4번까지는 아니다', () => {
  const song = (bars) => ({
    title: '되풀이',
    tracks,
    sections: [{ id: 'a', bars, notes: { mel: Array.from({ length: bars }, (_, i) => [i * 4, 4, 60, 90]) } }],
  });
  assert.deepEqual(rules(song(4)), []);
  const result = check(song(5));
  assert.deepEqual(result.findings.map((f) => [f.rule, f.level, f.bar]), [['repeat', 'warning', 5]]);
  assert.equal(result.passed, true);
});

test('형식이 틀리면 받지 않는다', () => {
  const bad = [
    { ...major(), bpm: 300 },
    { ...major(), tempo: 90 },
    { ...major(), tracks: [{ id: '__proto__', role: 'melody' }], sections: [] },
    { ...major(), tracks: [{ id: 'x', role: 'melody', instrument: 'drums' }], sections: [] },
    { ...major(), sections: [{ id: 'a', bars: 1, notes: { nope: [[0, 1, 60, 90]] } }] },
    // 같은 높이가 겹친다.
    { ...major(), sections: [{ id: 'a', bars: 1, notes: { mel: [[0, 4, 60, 90], [1, 1, 60, 90]] } }] },
  ];
  for (const content of bad) assert.throws(() => core.parseContent(content), core.BadInput, JSON.stringify(content));
});

test('구간을 고쳐도 다른 구간은 글자까지 같고, 되돌리면 그때 내용이며 옛 판이 남는다', () => {
  const store = new core.SongStore(join(dir, 'store'));
  const first = store.create(core.parseContent(major()));
  const before = store.read(first.id);

  const second = store.update(first.id, 1, '후렴 고침', (song) =>
    core.writeSection(song, 'b', { bpm: 140, notes: { mel: [[0, 16, 72, 90]] } }),
  );
  assert.equal(second.version, 2);
  assert.equal(JSON.stringify(second.sections[0]), JSON.stringify(before.sections[0]));
  assert.equal(JSON.stringify(second.sections[1].notes.drm), JSON.stringify(before.sections[1].notes.drm));
  assert.equal(second.sections[1].bpm, 140);

  const third = store.revert(first.id, 2, 1);
  assert.deepEqual(third, { ...before, version: 3 });
  assert.deepEqual(store.read(first.id, 1), before);
  assert.deepEqual(store.read(first.id, 2), second);
  assert.deepEqual(store.versions(first.id).map((v) => [v.version, v.change]), [[1, '새 곡'], [2, '후렴 고침'], [3, '1판으로 되돌림']]);
});

test('옛 base_version은 거절하고 데이터가 그대로다', () => {
  const root = join(dir, 'stale');
  const store = new core.SongStore(root);
  const { id } = store.create(core.parseContent(major()));
  store.update(id, 1, 'x', (song) => core.updateSong(song, { title: '둘' }));
  const snapshot = () => readdirSync(join(root, id)).sort().map((f) => [f, readFileSync(join(root, id, f), 'utf8')]);
  const before = snapshot();

  for (const base of [1, 3, undefined, '2']) {
    assert.throws(() => store.update(id, base, 'x', (song) => core.updateSong(song, { title: '셋' })));
  }
  assert.throws(() => store.revert(id, 1, 1), (e) => e instanceof core.StaleVersion && e.current === 2);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => store.read('../../etc'), core.NotFound);
});

test('곡 정보·트랙·구간을 더하고 빼고 순서를 바꾼다', () => {
  const song = core.parseContent(major());
  const next = core.updateSong(song, {
    title: '바꿈',
    update_tracks: [{ id: 'mel', instrument: 'harp' }],
    remove_tracks: ['drm'],
    add_tracks: [{ id: 'bas', role: 'bass' }],
    add_sections: [{ id: 'c', bars: 2 }],
    remove_sections: ['a'],
    section_order: ['c', 'b'],
  });
  assert.deepEqual(next.tracks.map((t) => [t.id, t.instrument]), [['mel', 'harp'], ['chd', 'piano'], ['bas', 'bass']]);
  assert.deepEqual(next.sections.map((s) => [s.id, Object.keys(s.notes)]), [['c', []], ['b', ['mel']]]);
  assert.equal(song.title, '장조', '원본은 바뀌지 않는다');
  assert.throws(() => core.updateSong(song, { section_order: ['a'] }), core.BadInput);
});

test('MIDI를 다시 읽으면 음표 수·시작·길이·높이가 같고 구간 빠르기가 담긴다', () => {
  const content = major();
  content.bpm = 96;
  content.sections[1].bpm = 132;
  // 셋잇단음표와 같은 높이가 잇닿은 음표.
  content.sections[1].notes.chd = [[0, 1 / 3, 60, 80], [1 / 3, 1 / 3, 60, 80], [2 / 3, 1 / 3, 64, 80]];
  content.sections.push({ id: 'c', bars: 2, bpm: 72, notes: { mel: [[0, 8, 60, 50]] } });
  const song = core.parseContent(content);
  const midi = core.readMidi(core.writeMidi(song));

  assert.equal(midi.format, 1);
  assert.deepEqual(midi.meter, [4, 4]);
  assert.deepEqual(midi.tempos.map((t) => [t.beat, Math.round(t.bpm)]), [[0, 96], [16, 132], [32, 72]]);
  assert.deepEqual(midi.tracks.map((t) => [t.name, t.channel]), [['멜로디', 0], ['코드', 1], ['드럼', 9]]);
  song.tracks.forEach((track, i) => {
    let offset = 0;
    const expected = song.sections.flatMap((s) => {
      const notes = (s.notes[track.id] ?? []).map(([start, dur, pitch, vel]) => [offset + start, dur, pitch, vel]);
      offset += s.bars * 4;
      return notes;
    });
    expected.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    assert.equal(midi.tracks[i].notes.length, expected.length, track.id);
    midi.tracks[i].notes.forEach((note, n) => {
      note.forEach((v, k) => assert.ok(Math.abs(v - expected[n][k]) < 1e-6, `${track.id} ${n}: ${note} ≠ ${expected[n]}`));
    });
  });
});
