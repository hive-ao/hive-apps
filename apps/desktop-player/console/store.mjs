/**
 * 앱 데이터 폴더의 시나리오·그림·실행 기록·허락. 화면 그림에는 사람의 내용이 담길 수 있어 이 폴더 밖에 쓰지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const IMAGE_NAME = /^[\p{L}\p{N}_-]{1,64}$/u;

function checkId(id, what) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error(`${what} id 가 잘못됐다`);
  return id;
}

export function createStore(root) {
  const dir = (...parts) => {
    const path = join(root, ...parts);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  };
  const write = (path, data) => {
    writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const writeJson = (path, value) => write(path, `${JSON.stringify(value, null, 2)}\n`);
  const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined);
  const listDirs = (name) => readdirSync(dir(name), { withFileTypes: true }).filter((e) => e.isDirectory() && ID.test(e.name)).map((e) => e.name);
  const imagePath = (base, name) => {
    if (!IMAGE_NAME.test(name)) throw new Error(`그림 이름은 글자·숫자·_·- 만 쓴다: ${name}`);
    return join(base, `${name}.png`);
  };
  const readImage = (base, name) => {
    const path = imagePath(base, name);
    return existsSync(path) ? readFileSync(path) : undefined;
  };

  return {
    scenarioIds: () => listDirs('scenarios'),
    scenario: (id) => readJson(join(dir('scenarios'), checkId(id, '시나리오'), 'scenario.json')),
    scenarioImage: (id, name) => readImage(join(dir('scenarios'), checkId(id, '시나리오'), 'images'), name),
    saveScenario(id, scenario, images) {
      const base = dir('scenarios', checkId(id, '시나리오'));
      rmSync(join(base, 'images'), { recursive: true, force: true });
      const folder = dir('scenarios', id, 'images');
      for (const [name, data] of Object.entries(images)) write(imagePath(folder, name), data);
      writeJson(join(base, 'scenario.json'), scenario);
    },
    deleteScenario(id) {
      rmSync(join(dir('scenarios'), checkId(id, '시나리오')), { recursive: true, force: true });
    },

    clip: (name) => readImage(dir('clips'), name),
    saveClip(name, data) {
      const path = imagePath(dir('clips'), name);
      write(path, data);
      return path;
    },

    runs: () => readdirSync(dir('runs')).filter((f) => f.endsWith('.json')).map((f) => readJson(join(dir('runs'), f))),
    run: (id) => readJson(join(dir('runs'), `${checkId(id, '실행')}.json`)),
    saveRun: (run) => writeJson(join(dir('runs'), `${checkId(run.id, '실행')}.json`), run),
    deleteRun(id) {
      rmSync(join(dir('runs'), `${checkId(id, '실행')}.json`), { force: true });
      rmSync(join(dir('runs'), id), { recursive: true, force: true });
    },
    saveShot(runId, index, data) {
      const path = join(dir('runs', checkId(runId, '실행')), `${index}.png`);
      write(path, data);
      return path;
    },

    grants: () => readJson(join(dir(), 'grants.json')) ?? [],
    saveGrants: (grants) => writeJson(join(dir(), 'grants.json'), grants),
  };
}
