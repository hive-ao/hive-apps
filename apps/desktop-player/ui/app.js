/**
 * 데스크톱 재생기 화면. 하이브가 `/apps/desktop-player/` 접두를 떼고 넘기므로 상대 경로만 쓴다.
 * 코어를 깨우는 status 는 PC를 고를 때와 사람이 청할 때만 부른다 — 되풀이해 부르면 손이 계속 떠 있다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DECISIONS = '/sessions?answer=decision';
const INTENT = 'desktop-player.intent';

const state = {
  scenarios: [], runs: [], grants: [], workers: [], cores: {},
  scenarioId: undefined, scenario: undefined, details: [], workerId: undefined,
  scene: undefined, confirming: false, notice: '',
  intent: JSON.parse(sessionStorage.getItem(INTENT) ?? 'null'),
};

async function call(name, args = {}) {
  const response = await fetch(`./api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '처리하지 못했다');
  return data;
}

function setIntent(intent) {
  state.intent = intent;
  if (intent) sessionStorage.setItem(INTENT, JSON.stringify(intent));
  else sessionStorage.removeItem(INTENT);
}

const appName = (bundle) => String(bundle).split('.').at(-1);
const workerName = (id) => state.workers.find((w) => w.id === id)?.name ?? id;
const runningRun = () => state.runs.find((r) => r.state === 'running' && r.worker === state.workerId);

/** 그 PC에서 재생할 수 없는 까닭. 아직 모르면 kind 가 checking 이다. */
function blocked() {
  const worker = state.workers.find((w) => w.id === state.workerId);
  if (!worker) return { kind: 'checking' };
  if (worker.connected === false) return { kind: 'os', why: '이 PC는 지금 연결돼 있지 않다.' };
  if (worker.core && worker.core !== 'installed') {
    const word = { installing: '재생 코어를 까는 중이다.', outdated: '재생 코어의 판이 앱과 다르다.' }[worker.core];
    return { kind: 'os', why: word ?? `지금은 macOS에서만 된다. ${worker.core_error || '이 PC에는 재생 코어가 없다.'}` };
  }
  const core = state.cores[worker.id];
  if (!core || core.loading) return { kind: 'checking' };
  if (core.error) return { kind: 'os', why: `지금은 macOS에서만 된다. ${core.error}` };
  if (!core.accessibility || !core.screen) return { kind: 'perm', core };
  return undefined;
}

async function checkCore(workerId) {
  if (!workerId || state.cores[workerId]?.loading) return;
  const worker = state.workers.find((w) => w.id === workerId);
  if (!worker || worker.connected === false || (worker.core && worker.core !== 'installed')) return;
  state.cores[workerId] = { ...state.cores[workerId], loading: true };
  try {
    const got = await call('status', { worker: workerId });
    state.cores[workerId] = got.core_error ? { error: got.core_error } : got.core;
  } catch (error) {
    state.cores[workerId] = { error: error.message };
  }
  render();
}

async function load() {
  const [{ scenarios }, { runs }, { grants }, { workers }] = await Promise.all([
    call('scenario_list'), call('run_list', { limit: 100 }), call('grant_list'), call('workers'),
  ]);
  scenarios.sort((a, b) => a.title.localeCompare(b.title, 'ko'));
  Object.assign(state, { scenarios, runs, grants, workers });
  const running = runs.find((r) => r.state === 'running');
  state.workerId ??= running?.worker ?? (workers.find((w) => w.default) ?? workers[0])?.id;
  if (!scenarios.some((s) => s.id === state.scenarioId)) {
    state.scenarioId = [running?.scenarioId, state.intent?.scenarioId, scenarios[0]?.id].find((id) => scenarios.some((s) => s.id === id));
    state.scene = undefined;
    state.confirming = false;
  }
  const id = state.scenarioId;
  const scenario = id ? (await call('scenario_get', { id })).scenario : undefined;
  const mine = runs.filter((r) => r.scenarioId === id).slice(0, 5);
  const details = await Promise.all(mine.map((r) => call('run_get', { run_id: r.id })));
  if (id !== state.scenarioId) return; // 읽는 사이에 다른 것을 골랐다.
  Object.assign(state, { scenario, details });
  if (!(state.workerId in state.cores)) void checkCore(state.workerId);
  await resume();
}

/** 허락을 기다리던 재생 — 모두 허락되면 다시 부른다. 줄이 하나라도 사라졌으면 그만 기다려 「재생」이 새로 묻게 한다. */
async function resume() {
  const { intent } = state;
  if (!intent) return;
  const found = intent.ids.map((id) => state.grants.find((g) => g.grant_id === id));
  if (found.some((g) => !g)) return setIntent(null);
  if (found.every((g) => g.state === 'granted')) {
    setIntent(null);
    await play(intent);
    await load();
  }
}

async function play({ scenarioId, workerId, verify }) {
  state.notice = '';
  try {
    const got = await call('play', { id: scenarioId, worker: workerId, verify });
    if (got.status === 'started') {
      setIntent(null);
      state.scene = undefined;
    } else {
      setIntent({ scenarioId, workerId, verify, ids: got.decisions.map((d) => d.grant_id) });
    }
  } catch (error) {
    state.notice = error.message;
  }
}

let chain = Promise.resolve();
let timer;
// 사람이 무엇을 누를 때마다 다음 차례를 다시 잡는다 — 기다림이 생겼으면 바로 잦아진다.
function schedule() {
  clearTimeout(timer);
  const busy = state.intent || state.runs.some((r) => r.state === 'running') || state.grants.some((g) => g.state === 'pending');
  timer = setTimeout(refresh, busy ? 1000 : 4000);
}

function refresh(task) {
  chain = chain.then(async () => {
    try {
      await task?.();
      await load();
    } catch (error) {
      state.notice = error.message;
    }
    render();
    schedule();
  });
  return chain;
}

function results(run) {
  if (!run) return {};
  const next = run.scenes.findIndex((s) => s.outcome === 'pending');
  return Object.fromEntries(run.scenes.map((s, i) => {
    const word = { passed: '통과', failed: '실패', skipped: '건너뜀' }[s.outcome]
      ?? (run.state === 'running' ? (i === next ? '하는 중' : '기다림') : run.state === 'stopped' && i === next ? '멈춤' : '하지 않음');
    return [s.scene, word];
  }));
}

const cls = (word) => (word === '통과' ? 'ok' : word === '실패' || word === '멈춤' ? 'bad' : 'sub');
const stoppedBy = (by) => ({ esc: 'Esc로 멈춤', revoke: '허락을 거둬 멈춤' })[by] ?? '단추로 멈춤';

function runWord(run) {
  if (run.state === 'running') return ['sub', '재생 중'];
  if (run.state === 'stopped') return ['bad', stoppedBy(run.by)];
  if (run.state === 'failed') {
    const at = run.scenes.findIndex((s) => s.outcome === 'failed');
    const number = state.scenario.scenes.findIndex((s) => s.id === run.scenes[at]?.scene) + 1;
    return ['bad', number ? `${number}번 장면에서 실패` : '실패'];
  }
  const skipped = run.scenes.filter((s) => s.outcome === 'skipped').length;
  return ['ok', skipped ? `통과, ${skipped}개 건너뜀` : '통과'];
}

function when(iso) {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return at.toDateString() === new Date().toDateString() ? `오늘 ${time}` : `${at.getMonth() + 1}월 ${at.getDate()}일 ${time}`;
}

const grantKind = (g) => (g.kind === 'app' ? '앱 다루기' : g.kind === 'key' ? '키 넣기' : /: (delete|admin) →/.test(g.text) ? '보내기·지우기' : '보내기');
const grantWhat = (g) => (g.kind === 'app' ? `${g.workerName}의 ${appName(g.app)}` : g.kind === 'key' ? `${appName(g.app)}에 ${g.keyName}` : `「${g.title}」의 되돌릴 수 없는 장면`);
const revokeButton = (g) => `<button data-act="revoke" data-id="${esc(g.grant_id)}" aria-label="${esc(grantWhat(g))} 허락 거두기">거두기</button>`;

function askNote() {
  const waited = state.intent && state.intent.scenarioId === state.scenarioId ? state.intent.ids : [];
  const rows = state.grants.filter((g) => g.state === 'pending' || waited.includes(g.grant_id));
  if (!rows.length) return '';
  const denied = rows.some((g) => g.state === 'denied');
  const lead = !waited.length ? '아래 허락을 하이브 결정으로 물었다. 답한 뒤 「재생」을 누른다.'
    : denied ? '거절한 허락이 있어 재생하지 않는다. 다시 물으려면 그 줄을 거두고 「재생」을 누른다.'
      : '아래 허락을 하이브 결정으로 물었다. 모두 허락하면 재생이 시작된다. 이 화면을 닫았으면 「재생」을 다시 누른다.';
  const word = { pending: ['', '기다림'], granted: ['ok', '허락함'], denied: ['bad', '거절함'] };
  return `<section class="note"><h2>하이브에서 허락을 기다린다</h2><p>${lead} 허락은 처음 한 번만 받고, 내용이나 받는 사람, 앱이 바뀌면 다시 묻는다.</p>
  <table aria-label="기다리는 허락"><thead><tr><th>허락</th><th>내용</th><th>상태</th><th></th></tr></thead><tbody>${rows.map((g) => `<tr><td>${grantKind(g)}</td><td>${esc(g.text)}</td><td class="${word[g.state][0]}">${word[g.state][1]}</td><td>${g.state === 'granted' ? '' : revokeButton(g)}</td></tr>`).join('')}</tbody></table>
  <div class="acts" style="margin-top:12px"><button class="go" data-act="decisions">결정 열기</button>${waited.length ? '<button data-act="cancel">재생 취소</button>' : ''}</div>
  <p class="sub" style="margin:10px 0 0">「검증만 하기」는 보내는 장면을 건너뛰어 보내기 허락이 없어도 된다. 앱과 키 허락은 필요하다.</p></section>`;
}

function grantSection() {
  const granted = state.grants.filter((g) => g.state === 'granted');
  return `<section><h2 class="sec">준 허락</h2><table aria-label="준 허락"><tbody>${granted.map((g) => `<tr><td>${grantKind(g)}</td><td>${esc(grantWhat(g))}</td><td style="text-align:right">${revokeButton(g)}</td></tr>`).join('') || '<tr><td class="sub">준 허락이 없다</td></tr>'}</tbody></table><p class="sub">거두면 다음 재생부터 다시 묻는다. 그 허락으로 도는 재생은 멈춘다.</p></section>`;
}

function headHtml() {
  const { scenario } = state;
  const running = runningRun();
  const off = blocked();
  const waiting = state.intent?.scenarioId === state.scenarioId && state.intent.workerId === state.workerId;
  return `<select class="pick" aria-label="시나리오" data-change="scenario">${state.scenarios.map((s) => `<option value="${esc(s.id)}" ${s.id === state.scenarioId ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>
  <div class="t"><h1>${esc(scenario.title)}</h1><span class="sub">${esc(scenario.apps.map(appName).join(', '))}에서 장면 ${scenario.scenes.length}개</span></div>
  <select aria-label="재생할 PC" data-change="worker">${state.workers.map((w) => `<option value="${esc(w.id)}" ${w.id === state.workerId ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
  ${running ? `<button class="halt" data-act="stop" data-id="${esc(running.id)}">멈춤</button>` : `<button data-act="verify" ${off ? 'disabled' : ''}>검증만 하기</button><button class="go" data-act="play" ${off || waiting ? 'disabled' : ''}>재생</button>`}`;
}

function stateNote() {
  const running = runningRun();
  const name = esc(workerName(state.workerId));
  if (running) {
    const detail = state.details.find((r) => r.id === running.id);
    const at = detail ? detail.scenes.findIndex((s) => s.outcome === 'pending') + 1 : 0;
    const what = detail ? (at ? `${at}번째 장면을 하고 있다.` : '') : `「${esc(running.title)}」를 하고 있다.`;
    return `<section class="note"><h2>${name}에서 재생 중</h2><p>${what} 위의 멈춤을 누르거나 그 PC에서 Esc를 누르면 멈춘다. 그 PC를 쓰는 사람이 있으면 잠시 손을 뗄 때까지 기다린다.</p></section>`;
  }
  const off = blocked();
  if (off?.kind === 'os') return `<section class="note"><h2>${name}에서는 재생할 수 없다</h2><p>${esc(off.why)} 위에서 다른 PC를 고른다.</p><div class="acts"><button data-act="recheck">다시 확인</button></div></section>`;
  if (off?.kind !== 'perm') return '';
  const flag = (on) => `<dd class="${on ? 'ok' : 'bad'}">${on ? '켜짐' : '꺼짐'}</dd>`;
  return `<section class="note"><h2>${name}에서 권한 두 개를 켜야 한다</h2><p>그 PC의 시스템 설정에서 「개인정보 보호 및 보안」을 열고 DesktopHand를 켠다. 목록에 이름이 없으면 아래 단추로 권한을 먼저 요청한다.</p><dl><dt>손쉬운 사용</dt>${flag(off.core.accessibility)}<dt>화면 및 시스템 오디오 녹음</dt>${flag(off.core.screen)}</dl><div class="acts"><button data-act="request">권한 요청하기</button><button data-act="recheck">다시 확인</button></div></section>`;
}

function mainHtml() {
  const { scenario, details } = state;
  const notice = state.notice ? `<p class="alert" role="alert">${esc(state.notice)}</p>` : '';
  if (!scenario) {
    const granted = state.grants.some((g) => g.state === 'granted');
    return `${notice}<section class="note"><h2>아직 시나리오가 없다</h2><p>하이브 세션에 「메모 앱에서 글을 저장하는 시나리오를 만들어 줘」처럼 말하면, 세션이 화면을 보며 장면을 적어 여기에 저장한다.</p></section>${askNote()}${granted ? grantSection() : ''}`;
  }
  const last = details[0];
  const res = results(last);
  const focus = scenario.scenes.findIndex((s) => ['실패', '멈춤', '하는 중'].includes(res[s.id]));
  const sel = state.scene ?? Math.max(focus, 0);
  const scene = scenario.scenes[sel] ?? scenario.scenes[0];
  const word = res[scene.id];
  const entry = last?.scenes.find((s) => s.scene === scene.id);
  const why = word === '실패' ? (entry?.error ?? last.error) : word === '멈춤' ? (last.by === 'esc' ? '그 PC에서 Esc를 눌러 멈췄다.' : `${stoppedBy(last.by)}했다.`) : '';
  const picture = entry?.shot
    ? `<div class="pic" role="img" aria-label="장면이 끝났을 때의 화면"><img alt="" src="./api/shot?run=${encodeURIComponent(last.id)}&scene=${encodeURIComponent(scene.id)}"></div>`
    : '<div class="pic none">아직 화면 그림이 없다</div>';
  const running = state.runs.some((r) => r.state === 'running' && r.scenarioId === state.scenarioId);
  return `${notice}${stateNote()}${askNote()}
  <div class="cols"><ol class="scenes">${scenario.scenes.map((s, i) => `<li><button class="scene" data-act="scene" data-id="${i}" aria-pressed="${i === sel}"><span class="sub">${i + 1}</span><span>${esc(s.caption ?? s.id)}<span class="sub">${esc(appName(s.app))}${s.writes ? ({ send: ', 실제로 보낸다', delete: ', 실제로 지운다' }[s.writes.kind] ?? ', 되돌릴 수 없다') : ''}</span></span><span class="${cls(res[s.id])}">${res[s.id] ?? ''}</span></button></li>`).join('')}</ol>
  <section class="shot"><h2>${esc(scene.caption ?? scene.id)}</h2>${picture}${why ? `<p>${esc(why)}</p>` : ''}</section></div>
  <section><h2 class="sec">실행 기록</h2><table><thead><tr><th>시각</th><th>PC</th><th class="hide">종류</th><th>결과</th></tr></thead><tbody>${details.map((r) => { const [tone, text] = runWord(r); return `<tr><td>${when(r.startedAt)}</td><td>${esc(r.workerName)}</td><td class="hide">${r.kind === 'try' ? '장면 시험' : r.verify ? '검증' : '재생'}</td><td class="${tone}">${text}</td></tr>`; }).join('') || '<tr><td class="sub" colspan="4">아직 재생한 적이 없다</td></tr>'}</tbody></table></section>
  ${grantSection()}
  <div>${state.confirming ? '<section class="note" role="group" aria-label="지우기 확인"><h2>이 시나리오를 지울까?</h2><p>장면, 저장해 둔 그림, 실행 기록이 함께 지워지고 되살릴 수 없다.</p><div class="acts"><button class="halt" data-act="delete">지우기</button><button data-act="keep">그대로 두기</button></div></section>' : `<button data-act="confirm" ${running ? 'disabled' : ''}>시나리오 지우기</button>`}</div>`;
}

const drawn = {};
// 같은 내용은 다시 그리지 않는다 — 고르던 칸이 닫히고 초점을 잃는다.
function paint(id, html) {
  if (drawn[id] === html) return;
  drawn[id] = html;
  $(id).innerHTML = html;
}

function render() {
  paint('items', state.scenarios.map((s) => `<button class="item" data-act="pick" data-id="${esc(s.id)}" aria-current="${s.id === state.scenarioId}"><b>${esc(s.title)}</b><span class="sub">${esc(s.apps.map(appName).join(', '))}</span></button>`).join(''));
  $('head').hidden = !state.scenario;
  paint('head', state.scenario ? headHtml() : '');
  paint('main', mainHtml());
}

function pick(id) {
  Object.assign(state, { scenarioId: id, scene: undefined, confirming: false, notice: '' });
  return refresh();
}

const start = (verify) => refresh(() => play({ scenarioId: state.scenarioId, workerId: state.workerId, verify }));

const ACTS = {
  pick,
  play: () => start(false),
  verify: () => start(true),
  stop: (id) => refresh(() => call('stop', { run_id: id })),
  cancel: () => { setIntent(null); render(); },
  decisions: () => window.top.location.assign(DECISIONS),
  revoke: (id) => refresh(() => call('grant_revoke', { grant_id: id })),
  scene: (index) => { state.scene = Number(index); render(); },
  confirm: () => { state.confirming = true; render(); },
  keep: () => { state.confirming = false; render(); },
  delete: () => refresh(async () => {
    state.confirming = false;
    await call('scenario_delete', { id: state.scenarioId });
  }),
  recheck: () => { delete state.cores[state.workerId]; return refresh(); },
  request: () => refresh(async () => {
    const core = state.cores[state.workerId];
    for (const which of ['accessibility', 'screen']) {
      if (!core?.[which]) await call('request_permission', { which, worker: state.workerId });
    }
    delete state.cores[state.workerId];
  }),
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-act]');
  if (!button || button.disabled) return;
  button.disabled = ['play', 'verify', 'stop', 'delete'].includes(button.dataset.act);
  delete drawn.head;
  void ACTS[button.dataset.act](button.dataset.id);
});
document.addEventListener('change', (event) => {
  const { change } = event.target.dataset;
  if (change === 'scenario') void pick(event.target.value);
  if (change === 'worker') {
    state.workerId = event.target.value;
    state.notice = '';
    render();
    void checkCore(state.workerId);
  }
});

void refresh();
