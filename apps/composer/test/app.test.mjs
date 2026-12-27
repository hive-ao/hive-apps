/**
 * 빌드한 서버를 띄워 AI 동작(MCP)과 화면 API·SSE를 함께 시험하고, HIVE_APP_DATA 밖에 쓰지 않는지 본다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { startApp } from './harness.mjs';

const ORIGIN = 'http://hive.test';
let app, songId;

before(async () => {
  app = await startApp(ORIGIN);
});
after(() => app?.stop());

/** 폴더 아래 모든 파일과 크기·수정 시각. */
function snapshot(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .map((p) => [relative(root, p), statSync(p).size, statSync(p).mtimeMs])
    .sort();
}
const outsideData = () => snapshot(app.root).filter(([p]) => !p.startsWith('app/data/'));

const act = async (name, args = {}) => {
  const { result } = await app.rpc('tools/call', { name, arguments: args });
  const text = result.content[0].text;
  return result.isError ? { error: text } : name === 'guide' ? text : JSON.parse(text);
};
const api = async (method, path, body, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${app.port}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, headers: res.headers, body: type.startsWith('application/json') ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
};

let initial;

test('설계의 동작이 모두 있고 쓰기 표시는 song_delete뿐이다', async () => {
  initial = outsideData();
  const { result } = await app.rpc('tools/list');
  assert.deepEqual(
    result.tools.map((t) => t.name).sort(),
    ['guide', 'section_write', 'song_check', 'song_create', 'song_delete', 'song_list', 'song_read', 'song_revert', 'song_update', 'song_versions'],
  );
  assert.deepEqual(result.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['song_delete']);
  assert.deepEqual(app.manifest.actions_write, ['song_delete']);
});

test('안내의 예를 그대로 부르면 검사를 통과한다', async () => {
  const examples = [...(await act('guide')).matchAll(/```json\n(.*)\n```/g)].map((m) => JSON.parse(m[1]));
  assert.equal(examples.length, 2);
  const created = await act('song_create', examples[0]);
  assert.deepEqual([created.version, created.check.passed, created.check.warnings], [1, true, 0]);
  songId = created.song_id;
  const written = await act('section_write', { ...examples[1], song_id: songId, base_version: 1 });
  assert.deepEqual([written.version, written.check.passed], [2, true]);
});

test('읽기는 구간·트랙으로 좁히고, 옛 base_version은 거절한다', async () => {
  const narrowed = await act('song_read', { song_id: songId, section_id: 'verse', track_id: 'bass' });
  assert.deepEqual(narrowed.tracks.map((t) => t.id), ['bass']);
  assert.deepEqual(Object.keys(narrowed.sections[0].notes), ['bass']);
  assert.equal(narrowed.section_order.length, 1);

  const stale = await act('song_update', { song_id: songId, base_version: 1, title: '덮어쓰기' });
  assert.match(stale.error, /지금 판은 2/);
  assert.equal((await act('song_read', { song_id: songId })).title, '작은 예');
  assert.match((await act('song_update', { song_id: songId, base_version: 2, titel: '오타' })).error, /모르는 칸 titel/);
});

test('화면 API — 고치고 되돌리고 MIDI를 받으며, 바뀌면 SSE로 알린다', async () => {
  const abort = new AbortController();
  const stream = await fetch(`http://127.0.0.1:${app.port}/ui/events`, { signal: abort.signal });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body.getReader();
  let buffer = '';
  const nextEvent = async () => {
    for (;;) {
      const found = buffer.match(/data: (.*)\n\n/);
      if (found) {
        buffer = buffer.slice(found.index + found[0].length);
        return JSON.parse(found[1]);
      }
      buffer += new TextDecoder().decode((await reader.read()).value);
    }
  };

  const read = await api('GET', `/ui/songs/${songId}`);
  assert.equal(read.body.song.version, 2);
  assert.equal(read.body.check.passed, true);

  // AI 쪽 동작으로 고쳐도 화면에 알림이 온다.
  await act('song_update', { song_id: songId, base_version: 2, title: 'AI가 고침' });
  assert.deepEqual(await nextEvent(), { song_id: songId, version: 3 });

  const written = await api('POST', `/ui/songs/${songId}/sections/verse`, { base_version: 3, bars: 4, change: '늘임' });
  assert.deepEqual([written.status, written.body.version], [200, 4]);
  assert.deepEqual(await nextEvent(), { song_id: songId, version: 4 });

  const stale = await api('POST', `/ui/songs/${songId}/update`, { base_version: 3, title: 'x' });
  assert.deepEqual([stale.status, stale.body.version], [409, 4]);

  const reverted = await api('POST', `/ui/songs/${songId}/revert`, { base_version: 4, version: 1 });
  assert.equal(reverted.body.version, 5);
  const versions = await api('GET', `/ui/songs/${songId}/versions`);
  assert.deepEqual(versions.body.versions.map((v) => v.version), [1, 2, 3, 4, 5]);
  assert.equal(versions.body.versions[3].change, '늘임');

  const midi = await api('GET', `/ui/songs/${songId}/midi`);
  assert.equal(new TextDecoder().decode(midi.body.slice(0, 4)), 'MThd');
  assert.match(midi.headers.get('content-disposition'), /attachment/);

  const list = await api('GET', '/ui/songs');
  assert.deepEqual(list.body.songs.map((s) => [s.id, s.version]), [[songId, 5]]);
  abort.abort();
});

test('낯선 출처·JSON 아닌 본문·틀린 주소는 거절한다', async () => {
  const evil = { Origin: 'http://evil.example' };
  assert.equal((await api('DELETE', `/ui/songs/${songId}`, undefined, evil)).status, 403);
  assert.equal((await api('GET', '/ui/events', undefined, evil)).status, 403);
  assert.equal((await api('POST', '/ui/songs', '{"title":"x"}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await api('POST', '/ui/songs', '{')).status, 400);
  assert.equal((await api('GET', '/ui/songs/..%2F..%2Fetc')).status, 404);
  assert.equal((await api('GET', '/ui/songs/00000000')).status, 404);
  assert.equal((await api('PUT', `/ui/songs/${songId}`)).status, 404);
  assert.equal((await act('song_list')).songs.length, 1);
});

test('지우면 사라지고, HIVE_APP_DATA 밖에는 아무것도 쓰지 않는다', async () => {
  assert.equal((await api('DELETE', `/ui/songs/${songId}`)).status, 200);
  assert.deepEqual((await act('song_list')).songs, []);
  await act('song_create', { title: '남길 곡' });
  assert.ok(snapshot(app.data).length > 0);
  assert.deepEqual(outsideData(), initial);
  assert.deepEqual(app.stray, [], 'stdout에는 MCP 말고 아무것도 없어야 한다');
});
