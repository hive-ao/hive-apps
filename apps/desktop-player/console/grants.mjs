/**
 * 허락 셋(PC와 앱의 짝 · 보내기와 지우기 · 키와 앱의 짝)을 하이브 결정으로 묻고 남기고 확인한다(설계 4절).
 * 사람의 답이 「한다」로 시작할 때만 허락이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { randomBytes } from 'node:crypto';

const NO_ANSWER = '답 없음';
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

export const appNeed = (worker, app) => ({
  key: `app:${worker.id}:${app}`,
  kind: 'app',
  worker: worker.id,
  workerName: worker.name,
  app,
  text: `「${worker.name}」에서 앱 ${app} 의 화면을 읽고 조작하게 허락한다 — 보내기 표시가 빠진 장면은 가려내지 못할 수 있다`,
});

export function writesNeed(scenario, scenes, print) {
  const writes = scenes.filter((s) => s.writes).map((s) => `${s.caption ?? s.id}: ${s.writes.kind} → ${s.writes.to} (${s.app})`);
  const typed = scenario.scenes.flatMap((s) => (s.do ?? []).filter((step) => step.do === 'type').map((step) => step.value));
  const content = typed.length ? ` · 넣는 글: ${clip(typed.join(' / '), 300)}` : '';
  return {
    key: `writes:${print}`,
    kind: 'writes',
    title: scenario.title,
    text: `시나리오 「${scenario.title}」의 되돌릴 수 없는 장면을 허락한다 — ${writes.join('; ')}${content} (내용·받는 사람·대상 앱·그림이 바뀌면 다시 묻는다)`,
  };
}

export const keyNeed = (keyName, app) => ({
  key: `key:${keyName}:${app}`,
  kind: 'key',
  keyName,
  app,
  text: `키 ${keyName} 를 앱 ${app} 의 비밀번호 칸에 넣게 허락한다`,
});

export function createGrants({ store, api }) {
  let queue = Promise.resolve();
  const locked = (task) => {
    const next = queue.then(task);
    queue = next.catch(() => {});
    return next;
  };

  return {
    list: () => store.grants(),
    has: (ids) => {
      const granted = new Set(store.grants().filter((g) => g.state === 'granted').map((g) => g.id));
      return ids.every((id) => granted.has(id));
    },

    /** 모두 허락됐으면 그 id 를, 아니면 거절됐거나 기다리는 것을 돌려준다. 없는 것은 한 번만 묻는다. */
    ensure: (needs) => locked(async () => {
      const granted = [];
      const waiting = [];
      const denied = [];
      for (const { text, ...need } of needs) {
        let grant = store.grants().find((g) => g.key === need.key);
        if (!grant) {
          const raised = await api('decision.raise', { text });
          grant = { id: `g-${randomBytes(4).toString('hex')}`, ...need, text, state: 'pending', decisionId: raised.decision_id, askedAt: new Date().toISOString() };
          store.saveGrants([...store.grants(), grant]);
        }
        const brief = { grant_id: grant.id, kind: grant.kind, decision_id: grant.decisionId, text: grant.text };
        if (grant.state === 'granted') granted.push(grant.id);
        else if (grant.state === 'denied') denied.push({ ...brief, answer: grant.answer });
        else waiting.push(brief);
      }
      return { granted, waiting, denied };
    }),

    answer: (decisionId, answer) => locked(async () => {
      const grants = store.grants();
      const grant = grants.find((g) => g.decisionId === decisionId && g.state === 'pending');
      if (!grant) return { applied: false };
      const text = String(answer ?? '').trim();
      // 답 없이 닫힌 것은 거절도 아니다 — 지우고 다음에 다시 묻는다.
      if (text.startsWith(NO_ANSWER) || !text) {
        store.saveGrants(grants.filter((g) => g !== grant));
        return { applied: true, state: 'none' };
      }
      Object.assign(grant, { state: text.startsWith('한다') ? 'granted' : 'denied', answer: text, answeredAt: new Date().toISOString() });
      store.saveGrants(grants);
      return { applied: true, state: grant.state };
    }),

    revoke: (id) => locked(async () => {
      const grants = store.grants();
      const grant = grants.find((g) => g.id === id);
      if (!grant) throw new Error('없는 허락이다');
      store.saveGrants(grants.filter((g) => g !== grant));
      return grant;
    }),
  };
}
