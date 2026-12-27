/**
 * 작곡 화면 — 하이브처럼 같은 출처 iframe으로 열어 설치된 Chrome에서 누른다.
 * `SHOT_DIR`을 주면 화면을 찍어 둔다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { startHive } from './hive.mjs';

let hive, browser;

before(async () => {
  hive = await startHive();
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=document-user-activation-required'] });
});
after(async () => {
  await browser?.close();
  hive?.stop();
});

const bars = (count, make) => Array.from({ length: count }, (_, bar) => make(bar * 4)).flat();
const section = (id, name, count, extra = {}) => ({
  id,
  name,
  bars: count,
  notes: {
    melody: bars(count, (at) => [[at, 1, 72, 90], [at + 1, 1, 76, 85], [at + 2, 1.5, 79, 85]]),
    chords: bars(count, (at) => [[at, 4, 60, 70], [at, 4, 64, 70], [at, 4, 67, 70]]),
    bass: bars(count, (at) => [[at, 2, 36, 90], [at + 2, 2, 43, 90]]),
    drums: bars(count, (at) => [[at, 0.25, 36, 100], [at + 1, 0.25, 38, 90], [at + 2, 0.25, 42, 80]]),
  },
  ...extra,
});
const SONG = {
  title: '비 갠 저녁',
  bpm: 90,
  tracks: [
    { id: 'melody', name: '멜로디', role: 'melody' },
    { id: 'chords', name: '코드', role: 'chords' },
    { id: 'bass', name: '베이스', role: 'bass' },
    { id: 'drums', name: '드럼', role: 'drums' },
  ],
  sections: [section('intro', '전주', 2), section('verse', '절', 4), section('chorus', '후렴', 4, { bpm: 110 })],
};

async function freshSong(content = SONG) {
  for (const s of (await hive.api('GET', '')).songs) await hive.api('DELETE', `/${s.id}`);
  return (await hive.api('POST', '', content)).song_id;
}
const stored = async (id) => (await hive.api('GET', `/${id}`)).song;

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(hive.origin);
  const frame = page.frameLocator('iframe');
  const inner = page.frames()[1] ?? (await page.waitForEvent('frameattached'));
  return { page, frame, inner, errors };
}

const shot = (page, name) => process.env.SHOT_DIR && page.screenshot({ path: join(process.env.SHOT_DIR, `${name}.png`) });

/** 조건이 참이 될 때까지 서버의 곡을 다시 읽는다. */
async function until(read, what) {
  for (let i = 0; i < 100; i++) {
    if (await read()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.fail(`시간 안에 되지 않았다: ${what}`);
}

/** 가로로 넘치거나 화면 밖으로 잘린 것이 없는가. */
async function assertFits({ inner }, width, height) {
  const found = await inner.evaluate(() => {
    const over = [document.documentElement, document.body, ...document.querySelectorAll('header, main, footer')]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.tagName);
    const outside = [...document.querySelectorAll('#play, #stop, #loop, #position, #time, #head button, #roll')]
      .filter((e) => e.offsetParent)
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1;
      })
      .map((e) => e.id || e.textContent);
    return { over, outside, size: [innerWidth, innerHeight] };
  });
  assert.deepEqual(found, { over: [], outside: [], size: [width, height] });
}

const pick = async (frame, trigger, option) => {
  await frame.getByRole('button', { name: trigger }).click();
  await frame.getByRole('option', { name: option }).click();
};
const menuItem = async (frame, name) => {
  await frame.getByRole('button', { name: '메뉴' }).click();
  await frame.getByRole('menuitem', { name }).click();
};
const point = (inner, index) => inner.evaluate((i) => window.composer.roll.point(i), index);

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`재생·음표 고치기·되돌리기·내려받기 (${width}×${height})`, async () => {
    const id = await freshSong();
    const view = await open(width, height);
    const { page, frame, inner, errors } = view;
    try {
      const play = frame.getByRole('button', { name: '재생', exact: true });
      await play.click();
      await frame.getByRole('button', { name: '멈춤' }).waitFor();
      const rms = await inner.evaluate(async () => {
        const { player } = window.composer;
        const analyser = player.context().createAnalyser();
        player.output().connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let max = 0;
        for (let i = 0; i < 20; i++) {
          await new Promise((done) => setTimeout(done, 50));
          analyser.getFloatTimeDomainData(samples);
          max = Math.max(max, Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / samples.length));
        }
        return { max, state: player.context().state };
      });
      assert.equal(rms.state, 'running');
      assert.ok(rms.max > 0.001, `RMS ${rms.max}`);
      await frame.getByRole('button', { name: '멈춤' }).click();
      await play.waitFor();
      await frame.getByRole('button', { name: '처음으로' }).click();
      assert.match(await frame.locator('#time').textContent(), /^0:00 \//);
      await assertFits(view, width, height);
      await shot(page, `composer-${width}`);

      // 옮기기 — 끌기 한 번이 판 하나.
      const before = (await stored(id)).sections[0].notes.melody[0];
      const from = await point(inner, 0);
      const beat = from.width + 1; // 길이 1박
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + beat / 4, from.y - 40, { steps: 8 });
      await page.mouse.up();
      await until(async () => (await stored(id)).version === 2, '끌기가 저장된다');
      const moved = (await stored(id)).sections[0].notes.melody[0];
      assert.equal(moved[0], before[0] + 0.25);
      assert.ok(moved[2] > before[2], `높이 ${moved[2]}`);

      // 길이 — 오른쪽 끝을 끈다.
      const edge = await point(inner, 0);
      await page.mouse.move(edge.x + edge.width / 2 - 3, edge.y);
      await page.mouse.down();
      await page.mouse.move(edge.x + edge.width / 2 - 3 - beat / 2, edge.y, { steps: 5 });
      await page.mouse.up();
      await until(async () => (await stored(id)).sections[0].notes.melody[0][1] < 1, '길이가 줄어든다');

      // 더하기·지우기 — 단추.
      const count = async () => (await stored(id)).sections[0].notes.melody.length;
      const start = await count();
      await frame.getByRole('button', { name: '더하기' }).click();
      await until(async () => (await count()) === start + 1, '더해진다');
      await frame.getByRole('button', { name: '지우기' }).click();
      await until(async () => (await count()) === start, '지워진다');

      // 빈 칸 두 번 누르기.
      const box = await frame.getByLabel('피아노 롤').boundingBox();
      const near = await point(inner, 2);
      await page.mouse.dblclick(box.x + box.width - 12, near.y - (width > 700 ? 30 : 40));
      await until(async () => (await count()) === start + 1, '두 번 눌러 더해진다');

      // 단추로 고치기(폰).
      await frame.getByRole('button', { name: '짧게' }).waitFor();
      const version = (await stored(id)).version;
      await frame.getByRole('button', { name: '위로' }).click();
      await frame.getByRole('button', { name: '위로' }).click();
      await until(async () => (await stored(id)).version === version + 2, '잇달아 누른 것이 모두 저장된다');
      await shot(page, `composer-${width}-edit`);

      // 되돌리기 — 판 고르기.
      await pick(frame, /^판:/, '1판, 새 곡');
      await until(async () => (await stored(id)).sections[0].notes.melody.length === start, '1판으로 되돌아간다');
      assert.deepEqual((await stored(id)).sections[0].notes.melody[0], before);

      for (const [item, magic] of [['MIDI로 내려받기', 'MThd'], ['WAV로 내려받기', 'RIFF']]) {
        const [download] = await Promise.all([page.waitForEvent('download'), menuItem(frame, item)]);
        assert.match(download.suggestedFilename(), /^비.*\.(mid|wav)$/);
        assert.equal(readFileSync(await download.path()).subarray(0, 4).toString(), magic);
      }
      await assertFits(view, width, height);
      assert.equal(await inner.locator('select').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}

test('좁은 폭(1000)·테마·맥락·곡 길이·새 곡 안내', async () => {
  const id = await freshSong({ ...SONG, lyrics: '<img src=x onerror=alert(1)>' });
  const view = await open(1000, 800);
  const { page, frame, inner, errors } = view;
  try {
    await frame.getByRole('navigation', { name: '곡 목록' }).waitFor();
    await frame.getByText('검사 통과').waitFor();
    await assertFits(view, 1000, 800);
    await shot(page, 'composer-1000');

    const listed = (await frame.locator('.song .sub').textContent()).split(', ')[1];
    await frame.locator('#time').filter({ hasText: '/' }).waitFor();
    assert.equal((await frame.locator('#time').textContent()).split(' / ')[1], listed);
    await frame.getByText('새 곡은 옆 대화에 시키면 됩니다.').filter({ visible: true }).waitFor();

    await frame.getByRole('group', { name: '구간' }).getByRole('button', { name: /후렴/ }).click();
    await until(async () => (await page.evaluate(() => window.contexts.at(-1)?.items ?? [])).includes('section_id=chorus'), '구간 맥락');
    await frame.getByRole('group', { name: '트랙' }).getByRole('button', { name: '베이스', exact: true }).click();
    await until(async () => (await page.evaluate(() => window.contexts.at(-1).items)).includes('track_id=bass'), '트랙 맥락');
    const context = await page.evaluate(() => window.contexts.at(-1));
    assert.deepEqual(context.items, [`song_id=${id}`, 'section_id=chorus', 'track_id=bass']);
    assert.match(context.text, /비 갠 저녁.*후렴.*베이스/);

    // 부모의 토큰을 따라가고, 바뀌면 바로 바뀐다.
    const background = () => inner.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await background(), 'rgb(250, 251, 252)');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await until(async () => (await background()) === 'rgb(18, 20, 28)', '어두운 화면');
    await shot(page, 'composer-1000-dark');

    // 가사는 글로만 들어간다.
    await menuItem(frame, '가사');
    assert.equal(await frame.getByRole('textbox', { name: '가사' }).inputValue(), '<img src=x onerror=alert(1)>');
    await page.keyboard.press('Escape');
    await frame.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await inner.locator('img').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`키보드·메뉴·트랙 끄기·안내 (${width}×${height})`, async () => {
    const id = await freshSong();
    const { page, frame, inner, errors } = await open(width, height);
    try {
      await frame.getByText('새 곡은 옆 대화에 시키면 됩니다.').filter({ visible: true }).waitFor();
      const focused = () => inner.evaluate(() => [document.activeElement.getAttribute('role'), document.activeElement.textContent]);

      const menu = frame.getByRole('button', { name: '메뉴' });
      await menu.focus();
      await page.keyboard.press('Enter');
      assert.deepEqual(await focused(), ['menuitem', 'MIDI로 내려받기']);
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await focused(), ['menuitem', 'WAV로 내려받기']);
      await page.keyboard.press('Escape');
      assert.equal(await inner.locator('[role=menu]').count(), 0);
      assert.deepEqual(await focused(), [null, '메뉴']);

      // 고르기 칸 — 열고 고른다.
      const instrument = frame.getByRole('button', { name: /^멜로디 악기:/ });
      await instrument.focus();
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await focused(), ['option', '피아노']);
      await page.keyboard.press('Escape');
      assert.equal(await inner.locator('[role=listbox]').count(), 0);
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await until(async () => (await stored(id)).tracks[0].instrument === 'vibraphone', '악기가 저장된다');

      // 트랙 끄기.
      const mute = frame.getByRole('button', { name: '베이스 끄기' });
      const look = () => mute.evaluate((b) => [b.getAttribute('aria-pressed'), b.textContent, getComputedStyle(b.parentElement).borderTopStyle]);
      // 저장 뒤 다시 읽을 때까지 기다린다(판 2).
      await frame.getByRole('button', { name: /^판: 2판/ }).waitFor();
      assert.deepEqual(await look(), ['false', '끄기', 'solid']);
      await mute.click();
      await frame.getByRole('button', { name: /^판: 3판/ }).waitFor();
      assert.deepEqual(await look(), ['true', '꺼짐', 'dashed']);
      await shot(page, `composer-${width}-muted`);

      // 피아노 롤을 키보드로.
      const notes = async () => (await stored(id)).sections[0].notes.melody;
      const [first] = await notes();
      await frame.getByLabel('피아노 롤').focus();
      await page.keyboard.press('ArrowRight'); // 고르기
      await page.keyboard.press('ArrowRight');
      await until(async () => (await notes())[0][0] === first[0] + 0.25, '옮겨진다');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Shift+ArrowLeft');
      await until(async () => (await notes())[0][2] === first[2] + 1 && (await notes())[0][1] === first[1] - 0.25, '높이와 길이');
      const count = (await notes()).length;
      await page.keyboard.press('Enter');
      await until(async () => (await notes()).length === count + 1, '더해진다');
      await page.keyboard.press('Delete');
      await until(async () => (await notes()).length === count, '지워진다');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}

test('다른 쪽의 고침이 저절로 보이고, 옛 판에서 고친 것은 거절해 알린다', async () => {
  const id = await freshSong();
  const { page, frame, inner } = await open(1440, 900);
  try {
    await frame.getByText('검사 통과').waitFor();
    await hive.api('POST', `/${id}/update`, { base_version: 1, title: '세션이 고친 이름' });
    await frame.getByRole('heading', { name: '세션이 고친 이름' }).waitFor();
    await frame.getByRole('navigation', { name: '곡 목록' }).getByText('세션이 고친 이름').waitFor();

    // 끄는 사이에 바뀌면, 놓은 것은 저장하지 않고 새 판을 읽는다.
    const from = await point(inner, 0);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y - 45, { steps: 5 });
    await hive.api('POST', `/${id}/sections/intro`, { base_version: 2, notes: { melody: [[0, 4, 60, 90]] } });
    await page.waitForTimeout(300);
    await page.mouse.up();
    await frame.getByRole('alert').filter({ hasText: '그사이 곡이 바뀌어' }).waitFor();
    assert.deepEqual((await stored(id)).sections[0].notes.melody, [[0, 4, 60, 90]]);
    assert.equal((await stored(id)).version, 3);
    await frame.getByRole('button', { name: '판: 3판, 전주 구간 고침' }).waitFor();

    // 재생 중에 바뀌면 다음 구간 경계에서 넘어간다.
    await frame.getByRole('button', { name: '재생', exact: true }).click();
    await hive.api('POST', `/${id}/update`, { base_version: 3, title: '재생 중 고침' });
    await frame.getByRole('heading', { name: '재생 중 고침' }).waitFor();
    await frame.getByRole('button', { name: '멈춤' }).click();
  } finally {
    await page.close();
  }
});

/** 다음 곡 읽기(또는 `method` 요청) 하나를 붙잡는다 — 답은 그때 것을 받아 두고 `release()`에서 넘긴다. */
async function holdRead(page, path, method = 'GET') {
  let release, caught;
  const gate = new Promise((done) => (release = done));
  const held = new Promise((done) => (caught = done));
  let armed = true;
  await page.route(`**/ui/songs/${path}`, async (route) => {
    if (!armed || route.request().method() !== method) return route.fallback();
    armed = false;
    const response = await route.fetch();
    caught();
    await gate;
    await route.fulfill({ response });
  });
  return { held, release };
}

test('저장 뒤 읽는 사이에 잇달아 고쳐도 고른 음표가 남는다', async () => {
  const id = await freshSong();
  const { page, frame, inner, errors } = await open(390, 844);
  try {
    await frame.getByText('검사 통과').waitFor();
    const first = (await stored(id)).sections[0].notes.melody[0];
    const at = await point(inner, 0);
    await page.mouse.click(at.x, at.y);
    const read = await holdRead(page, id);
    const up = frame.getByRole('button', { name: '위로' });
    await up.click();
    await read.held;
    await up.click();
    read.release();
    await until(async () => (await stored(id)).version === 3, '두 번이 저장된다');
    await frame.getByRole('button', { name: /^판: 3판/ }).waitFor();
    assert.equal(await up.isEnabled(), true, '고른 음표가 남는다');
    await up.click();
    await frame.getByRole('button', { name: /^판: 4판/ }).waitFor();
    assert.deepEqual((await stored(id)).sections[0].notes.melody[0], [first[0], first[1], first[2] + 3, first[3]]);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('다른 쪽의 새 판을 읽는 사이에 고친 것은 덮지 않고 거절해 알린다', async () => {
  const id = await freshSong();
  const { page, frame, inner } = await open(390, 844);
  try {
    await frame.getByText('검사 통과').waitFor();
    const at = await point(inner, 0);
    await page.mouse.click(at.x, at.y);
    const read = await holdRead(page, id);
    await hive.api('POST', `/${id}/sections/intro`, { base_version: 1, notes: { melody: [[0, 4, 60, 90]] } });
    await read.held;
    await frame.getByRole('button', { name: '위로' }).click();
    read.release();
    await frame.getByRole('alert').filter({ hasText: '그사이 곡이 바뀌어' }).waitFor();
    await frame.getByRole('button', { name: '판: 2판, 전주 구간 고침' }).waitFor();
    assert.deepEqual((await stored(id)).sections[0].notes.melody, [[0, 4, 60, 90]]);
    assert.equal((await stored(id)).version, 2);
  } finally {
    await page.close();
  }
});

// [응답 지연 ms, 누른 간격 ms] — 저장과 읽기가 누름과 겹치는 조건들.
for (const [delay, gap] of [[0, 400], [50, 120], [150, 250], [150, 400], [300, 400]]) {
  test(`답이 ${delay}ms 늦어도 ${gap}ms 간격으로 더한 음표 다섯 개가 모두 남는다`, { timeout: 60_000 }, async () => {
    const id = await freshSong({ ...SONG, sections: [{ id: 'intro', name: '전주', bars: 16, notes: { melody: [[0, 1, 72, 90]] } }] });
    const { page, frame, inner, errors } = await open(1440, 900);
    try {
      await frame.getByText('검사 통과').or(frame.getByRole('button', { name: /^검사/ })).first().waitFor();
      const at = await point(inner, 0);
      await page.mouse.click(at.x, at.y);
      let waiting = 0;
      await page.route('**/ui/songs**', async (route) => {
        waiting++;
        const response = await route.fetch();
        await new Promise((done) => setTimeout(done, delay));
        await route.fulfill({ response });
        waiting--;
      });
      for (let i = 0; i < 5; i++) {
        await frame.getByRole('button', { name: '더하기' }).click();
        await page.waitForTimeout(gap);
      }
      // 줄 선 저장이 다 끝날 때까지 — 요청이 1초 동안 없으면 끝난 것이다.
      for (let quiet = 0; quiet < 20; quiet = waiting ? 0 : quiet + 1) await page.waitForTimeout(50);
      assert.equal((await stored(id)).sections[0].notes.melody.length, 6);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}

test('판 글은 구간 이름으로 보인다 — 옛 글의 구간 id도, 직접 적은 글은 그대로', async () => {
  const id = await freshSong({ ...SONG, sections: [section('chorus2', '후렴 2', 2)] });
  const write = (base_version, extra) => hive.api('POST', `/${id}/sections/chorus2`, { base_version, notes: { melody: [[0, 4, 60, 90]] }, ...extra });
  await write(1, { change: 'chorus2 구간 고침' }); // 0.2.0이 저장한 글
  await write(2, {});
  await write(3, { change: 'chorus2를 더 밝게' });
  assert.equal((await hive.api('GET', `/${id}/versions`)).versions[2].change, '후렴 2 구간 고침');
  const { page, frame } = await open(1440, 900);
  try {
    await frame.getByRole('button', { name: '판: 4판, chorus2를 더 밝게' }).click();
    for (const name of ['3판, 후렴 2 구간 고침', '2판, 후렴 2 구간 고침', '4판, chorus2를 더 밝게']) {
      await frame.getByRole('option', { name }).or(frame.getByRole('menuitemradio', { name })).first().waitFor();
    }
  } finally {
    await page.close();
  }
});

/** 곡 A를 연 채 곡 B를 만들고, B 읽기를 붙잡은 채 목록에서 고른다. */
async function switching() {
  const a = await freshSong({ ...SONG, title: '앞 곡' });
  const view = await open(1440, 900);
  await view.frame.getByRole('heading', { name: '앞 곡' }).waitFor();
  const b = (await hive.api('POST', '', { ...SONG, title: '새로 고른 곡' })).song_id;
  const inList = view.frame.getByRole('navigation', { name: '곡 목록' }).getByRole('button', { name: /새로 고른 곡/ });
  await inList.waitFor();
  const at = await point(view.inner, 0);
  await view.page.mouse.click(at.x, at.y);
  const read = await holdRead(view.page, b);
  await inList.click();
  await read.held;
  return { ...view, a, b, read, up: view.frame.getByRole('button', { name: '위로' }) };
}

test('다른 곡을 읽는 사이에 고친 것은 앞 곡에 저장하고, 화면은 새 곡에 남는다', { timeout: 60_000 }, async () => {
  const { page, frame, errors, a, b, read, up } = await switching();
  try {
    const [first] = (await stored(a)).sections[0].notes.melody;
    const other = await stored(b);
    await up.click();
    await up.click();
    read.release();
    await until(async () => (await stored(a)).version === 3, '앞 곡에 두 번 저장된다');
    assert.deepEqual((await stored(a)).sections[0].notes.melody[0], [first[0], first[1], first[2] + 2, first[3]]);
    await frame.getByRole('heading', { name: '새로 고른 곡' }).waitFor();
    await frame.getByRole('button', { name: '판: 1판, 새 곡' }).waitFor();
    assert.deepEqual(await stored(b), other);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('앞 곡에 저장하지 못하면 알리고, 그 뒤 새 곡에서 고친 것은 저장한다', { timeout: 60_000 }, async () => {
  const { page, frame, inner, a, b, read, up } = await switching();
  try {
    await hive.api('POST', `/${a}/sections/intro`, { base_version: 1, notes: { melody: [[0, 4, 60, 90]] } });
    const write = await holdRead(page, `${a}/sections/intro`, 'POST');
    await up.click();
    read.release();
    await write.held;
    await frame.getByRole('heading', { name: '새로 고른 곡' }).waitFor();
    const [first] = (await stored(b)).sections[0].notes.melody;
    const at = await point(inner, 0);
    await page.mouse.click(at.x, at.y);
    await up.click();
    write.release();
    await frame.getByRole('alert').filter({ hasText: '「앞 곡」' }).waitFor();
    await until(async () => (await stored(b)).version === 2, '새 곡의 고침이 저장된다');
    assert.equal((await stored(b)).sections[0].notes.melody[0][2], first[2] + 1);
    assert.deepEqual((await stored(a)).sections[0].notes.melody, [[0, 4, 60, 90]]);
    await frame.getByRole('heading', { name: '새로 고른 곡' }).waitFor();
  } finally {
    await page.close();
  }
});

test('검사에 걸린 것을 펼쳐 누르면 그 자리로 간다 · 이름 고치기 · 곡 지우기', async () => {
  const broken = structuredClone(SONG);
  broken.sections[2].notes.bass[3] = [6, 2, 37, 90]; // 조에 없는 음
  const id = await freshSong(broken);
  const { page, frame, errors } = await open(1440, 900);
  try {
    await frame.getByRole('button', { name: '검사 오류 1' }).click();
    await frame.getByRole('list', { name: '검사 결과' }).getByRole('button', { name: /후렴.*베이스/ }).click();
    assert.equal(await frame.getByRole('group', { name: '구간' }).getByRole('button', { name: /후렴/ }).getAttribute('aria-pressed'), 'true');
    assert.equal(await frame.getByRole('button', { name: '베이스', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.match(await frame.getByRole('status').textContent(), /2마디 3박, 도♯2/);
    await shot(page, 'composer-check');

    await menuItem(frame, '이름 고치기');
    await frame.getByRole('textbox', { name: '이름 고치기' }).fill('<b>새 이름</b>');
    await page.keyboard.press('Enter');
    await frame.getByRole('heading', { name: '<b>새 이름</b>' }).waitFor();

    await menuItem(frame, '곡 지우기');
    await frame.getByRole('dialog').getByRole('button', { name: '취소' }).click();
    assert.equal((await stored(id)).title, '<b>새 이름</b>');
    await menuItem(frame, '곡 지우기');
    await frame.getByRole('dialog').getByRole('button', { name: '지우기' }).click();
    await frame.getByRole('heading', { name: '아직 곡이 없습니다' }).waitFor();
    assert.deepEqual((await hive.api('GET', '')).songs, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('음표 2,000개 곡을 재생해도 늦은 예약이 없다', async (t) => {
  // 8분음표로 채운 네 트랙 — 16마디 구간 넷.
  const dense = (id) => ({
    id,
    name: id,
    bars: 16,
    notes: Object.fromEntries(
      [['melody', 72], ['chords', 60], ['bass', 36], ['drums', 42]].map(([track, pitch]) => [track, Array.from({ length: 128 }, (_, i) => [i / 2, 0.5, pitch, 80])]),
    ),
  });
  await freshSong({ ...SONG, bpm: 160, sections: ['a', 'b', 'c', 'd'].map(dense) });
  const { page, frame, inner } = await open(1440, 900);
  try {
    await frame.getByRole('button', { name: '재생', exact: true }).click();
    await inner.evaluate(() => {
      window.long = [];
      new PerformanceObserver((list) => window.long.push(...list.getEntries().map((e) => e.duration))).observe({ entryTypes: ['longtask'] });
    });
    await page.waitForTimeout(30_000);
    const found = await inner.evaluate(() => ({ long: window.long, stats: window.composer.player.stats() }));
    const over = found.long.filter((d) => d > 50);
    t.diagnostic(`음표 2048개 30초: 50ms 넘는 긴 작업 ${over.length}개, 가장 긴 것 ${Math.round(Math.max(0, ...over))}ms, 예약 ${found.stats.scheduled}, 늦은 예약 ${found.stats.late}`);
    assert.ok(found.stats.scheduled > 300, JSON.stringify(found.stats));
    assert.equal(found.stats.late, 0);
  } finally {
    await page.close();
  }
});
