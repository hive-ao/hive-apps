/**
 * 시나리오의 꼴 검사와 허락의 셈값(설계 3절·4절).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { createHash } from 'node:crypto';
import { IMAGE_NAME } from './store.mjs';

const ACTIONS = ['open', 'window', 'click', 'double_click', 'right_click', 'type', 'shortcut', 'scroll', 'drag', 'wait', 'read', 'key'];
const PRESSES = ['click', 'double_click', 'right_click', 'drag'];
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TARGET = /^(name:.+|role:[A-Za-z]+(\[.+\])?|text:.+|image:.+)$/s;
const KEY_NAME = /^DESKTOP_[A-Z0-9_]+$/;
// 이름으로 다 가릴 수는 없다 — 그래서 앱 허락 글에 그 사실을 적는다.
const IRREVERSIBLE = /보내기|전송|삭제|지우기|(?<![a-z])(send|delete)(?![a-z])/i;

export const targetsOf = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(where, message) {
  throw new Error(`${where}: ${message}`);
}

function onlyFields(value, fields, where) {
  for (const key of Object.keys(value)) if (!fields.includes(key)) fail(where, `모르는 칸 ${key}`);
}

function checkTargets(value, where) {
  const targets = targetsOf(value);
  if (!targets.length) fail(where, '대상이 없다');
  for (const target of targets) {
    if (typeof target !== 'string' || !TARGET.test(target)) fail(where, `대상은 name:·role:·text:·image: 꼴이다(좌표로는 누르지 않는다): ${JSON.stringify(target)}`);
  }
}

/** 장면이 가리키는 그림 이름. */
export function imageNames(scenes) {
  const names = new Set();
  for (const scene of scenes) {
    const targets = [
      ...(scene.do ?? []).flatMap((step) => [...targetsOf(step.target), ...targetsOf(step.to)]),
      ...(scene.expect ?? []).map((e) => e.replace(/^!/, '')),
    ];
    for (const target of targets) if (target.startsWith('image:')) names.add(target.slice('image:'.length));
  }
  return [...names].sort();
}

export const keyNamesOf = (scene) => (scene.do ?? []).filter((step) => step.do === 'key').map((step) => step.keyName);

export function checkScenario(scenario) {
  if (!isObject(scenario)) fail('시나리오', '객체가 아니다');
  onlyFields(scenario, ['title', 'apps', 'scenes'], '시나리오');
  if (!isText(scenario.title)) fail('title', '제목이 없다');
  const { apps, scenes } = scenario;
  if (!Array.isArray(apps) || !apps.length || !apps.every((a) => typeof a === 'string' && BUNDLE.test(a))) fail('apps', '번들 id 목록이 필요하다');
  if (!Array.isArray(scenes) || !scenes.length) fail('scenes', '장면이 없다');

  const ids = new Set();
  const keyApps = new Map();
  for (const [index, scene] of scenes.entries()) {
    const where = `scenes[${index}]`;
    if (!isObject(scene)) fail(where, '객체가 아니다');
    onlyFields(scene, ['id', 'caption', 'app', 'window', 'do', 'expect', 'writes', 'rewrite'], where);
    if (!isText(scene.id) || ids.has(scene.id)) fail(where, 'id 가 없거나 겹친다');
    ids.add(scene.id);
    if (!apps.includes(scene.app)) fail(where, 'app 은 apps 안에 있어야 한다');
    if (scene.window !== undefined && typeof scene.window !== 'string') fail(where, 'window 는 글이다');
    if (scene.rewrite !== undefined && typeof scene.rewrite !== 'boolean') fail(where, 'rewrite 는 true·false 다');
    if (scene.writes !== undefined) {
      if (!isObject(scene.writes) || !['send', 'delete', 'admin'].includes(scene.writes.kind) || !isText(scene.writes.to)) {
        fail(where, 'writes 는 {kind: send|delete|admin, to: 받는 사람이나 대상} 이다');
      }
    }
    const steps = scene.do ?? [];
    const expect = scene.expect ?? [];
    if (!Array.isArray(steps) || !Array.isArray(expect)) fail(where, 'do·expect 는 배열이다');
    if (!steps.length && !expect.length) fail(where, 'do 나 expect 가 있어야 한다');
    for (const entry of expect) {
      if (typeof entry !== 'string') fail(where, 'expect 는 대상 글이다');
      checkTargets(entry.replace(/^!/, ''), `${where}.expect`);
    }
    for (const [at, step] of steps.entries()) {
      const here = `${where}.do[${at}]`;
      if (!isObject(step) || !ACTIONS.includes(step.do)) fail(here, `do 는 ${ACTIONS.join('·')} 가운데 하나다`);
      if (PRESSES.includes(step.do) || step.target !== undefined) checkTargets(step.target, here);
      if (step.do === 'drag' || step.to !== undefined) checkTargets(step.to, here);
      if (step.do === 'type' && typeof step.value !== 'string') fail(here, 'value 가 없다');
      if (step.do === 'shortcut' && !isText(step.keys)) fail(here, 'keys 가 없다');
      // 엔진은 숫자가 아닌 값을 거르지 않고 손에 넘긴다 — 저장에서 막는다.
      if (step.do === 'scroll') {
        for (const field of ['dx', 'dy']) if (step[field] !== undefined && !Number.isFinite(step[field])) fail(here, `${field} 는 수다`);
      }
      if (step.do === 'wait' && step.seconds !== undefined && !(Number.isFinite(step.seconds) && step.seconds > 0 && step.seconds <= 60)) {
        fail(here, 'seconds 는 0보다 크고 60 이하인 수다');
      }
      if (step.do === 'window' && step.value !== undefined && !isText(step.value)) fail(here, 'value 는 고를 창 제목의 일부(빈 글이 아닌 글)다');
      if (step.do === 'key') {
        if (step.value !== undefined) fail(here, '키 값은 적지 않는다 — keyName 만 적는다');
        if (!KEY_NAME.test(step.keyName ?? '')) fail(here, 'keyName 은 DESKTOP_ 으로 시작하는 대문자 키 이름이다');
        if ((keyApps.get(step.keyName) ?? scene.app) !== scene.app) fail(here, `키 ${step.keyName} 는 한 시나리오에서 앱 하나에만 쓴다`);
        keyApps.set(step.keyName, scene.app);
      }
      if (!scene.writes && PRESSES.includes(step.do)) {
        const pressed = [...targetsOf(step.target), ...targetsOf(step.to)].find((t) => IRREVERSIBLE.test(t));
        if (pressed) fail(here, `「${pressed}」 를 누르는 장면에는 writes 를 달아야 한다`);
      }
    }
  }
  for (const name of imageNames(scenes)) if (!IMAGE_NAME.test(name)) fail('image', `그림 이름은 글자·숫자·_·- 만 쓴다: ${name}`);
  return scenario;
}

const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

/**
 * 보내기·지우기 허락의 셈값. 보낼 글을 앞 장면이 적을 수 있어 writes 장면만이 아니라 모든 장면의 동작을 넣는다.
 * 제목·설명(caption)은 하는 일을 바꾸지 않아 뺀다.
 */
export function fingerprint(scenario, images) {
  const hashes = {};
  for (const [name, data] of Object.entries(images)) hashes[name] = createHash('sha256').update(data).digest('hex');
  const scenes = scenario.scenes.map(({ caption, ...scene }) => scene);
  return createHash('sha256').update(canonical({ apps: scenario.apps, scenes, images: hashes })).digest('hex');
}
