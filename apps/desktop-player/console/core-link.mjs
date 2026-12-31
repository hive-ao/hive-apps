/**
 * PC마다 코어 통로 하나. JSON 한 줄씩 주고받고(설계 3절 「콘솔과 코어의 약속」), id 없는 줄은 재생 소식이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
const REPLY_TIMEOUT = 40_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createCoreLinks({ api, onEvent, onDown, isBusy, idleMs = 60_000 }) {
  const links = new Map();

  function drop(link, reason) {
    if (link.dead) return;
    link.dead = true;
    clearTimeout(link.idle);
    if (links.get(link.worker) === link) links.delete(link.worker);
    for (const waiter of link.waiting.values()) waiter.reject(new Error(reason));
    link.waiting.clear();
    onDown(link.worker, reason);
  }

  async function receive(link) {
    let failures = 0;
    while (!link.dead) {
      try {
        const got = await api('core.receive', { channel_id: link.id, after: link.after, wait: 25 });
        failures = 0;
        if (link.dead) return;
        for (const { seq, line } of got.lines ?? []) {
          link.after = seq;
          handle(link, line);
        }
        if (got.closed) drop(link, `코어 통로가 닫혔다: ${got.reason ?? ''}`);
      } catch (error) {
        if (error.status === 429) await sleep((error.retryAfter || 5) * 1000);
        else if (error.status === 404 || (failures += 1) >= 3) drop(link, `코어 통로가 끊겼다: ${error.message}`);
        else await sleep(failures * 1000);
      }
    }
  }

  function handle(link, line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id === undefined) return onEvent(link.worker, message);
    const waiter = link.waiting.get(message.id);
    link.waiting.delete(message.id);
    if (message.ok) waiter?.resolve(message.result);
    else waiter?.reject(new Error(String(message.error)));
  }

  function open(worker) {
    let link = links.get(worker);
    if (!link) {
      link = { worker, seq: 1, after: 0, serial: 0, waiting: new Map(), dead: false, sending: Promise.resolve() };
      links.set(worker, link);
      link.ready = api('core.open', { worker }).then((opened) => {
        link.id = opened.channel_id;
        void receive(link);
      });
      link.ready.catch((error) => drop(link, error.message));
    }
    return link;
  }

  // 쓰지 않는 통로는 닫는다 — 코어와 손이 끝나 메뉴 막대의 표시가 사라진다.
  function rest(link) {
    clearTimeout(link.idle);
    link.idle = setTimeout(() => {
      if (link.dead || link.waiting.size || isBusy(link.worker)) return rest(link);
      link.dead = true;
      links.delete(link.worker);
      api('core.close', { channel_id: link.id }).catch(() => {});
    }, idleMs);
    link.idle.unref();
  }

  async function request(worker, cmd, args = {}) {
    const link = open(worker);
    await link.ready;
    const id = (link.serial += 1);
    const reply = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        link.waiting.delete(id);
        reject(new Error(`코어가 ${REPLY_TIMEOUT / 1000}초 안에 답하지 않았다`));
      }, REPLY_TIMEOUT);
      link.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
    reply.catch(() => {});
    // 보내는 번호가 엇갈리지 않게 차례로 보낸다.
    const sent = link.sending.then(async () => {
      const result = await api('core.send', { channel_id: link.id, seq: link.seq, lines: [JSON.stringify({ id, cmd, ...args })] });
      if (result.closed) throw new Error(`코어 통로가 닫혔다: ${result.reason ?? ''}`);
      link.seq = result.next;
    });
    link.sending = sent.catch(() => {});
    try {
      await sent;
    } catch (error) {
      drop(link, error.message);
    }
    try {
      return await reply;
    } finally {
      if (!link.dead) rest(link);
    }
  }

  return { request };
}
