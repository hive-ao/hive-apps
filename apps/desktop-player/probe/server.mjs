/**
 * 실측용 앱의 콘솔. 앱 동작을 표준 입출력 MCP 로 내고, 받은 동작을 코어 통로로 넘긴다.
 * 의존 없이 node 만으로 돈다 — 폴더 설치에 npm install 이 필요 없게.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { createInterface } from 'node:readline';

const text = { type: 'string' };
const ACTIONS = {
  'probe.status': { read: true, description: '손의 권한 두 개와 책임 프로세스' },
  'probe.request': {
    read: true,
    description: '권한 요청 안내를 띄운다(켜는 것은 사람)',
    properties: { which: { type: 'string', enum: ['accessibility', 'screen'] } },
    required: ['which'],
  },
  'probe.front': { read: true, description: '앞에 있는 앱과 창' },
  'probe.open_editor': { read: true, description: '텍스트 편집기에 빈 시험 파일을 연다' },
  'probe.names': { read: true, description: '텍스트 편집기의 접근성 이름' },
  'probe.press': {
    description: '텍스트 편집기 시험 창에서 이름으로 찾아 누른다',
    properties: { name: text, role: text },
    required: ['name'],
  },
  'probe.type': { description: '텍스트 편집기 시험 창에 글자를 넣는다', properties: { text }, required: ['text'] },
  'probe.shot': { read: true, description: '텍스트 편집기 창을 찍고 크기만 돌려준 뒤 지운다' },
  'probe.esc': { read: true, description: '다른 앱에서 누른 Esc 를 기다린다', properties: { seconds: { type: 'number' } } },
  'probe.esc_pair': {
    description: '손 하나가 Esc 를 듣는 동안 다른 손이 텍스트 편집기 시험 창에 키를 보낸다. f19 는 대조용이다',
    properties: { key: { type: 'string', enum: ['esc', 'f19'] } },
    required: ['key'],
  },
  'probe.password': {
    description: '시스템 인증 창을 띄우고 가짜 글자를 넣어 본 뒤 취소한다. 진짜 비밀번호를 넣지 않는다',
    properties: { fake_text: text },
    required: ['fake_text'],
  },
  'probe.stop': { read: true, description: '코어 통로를 닫는다(코어와 손이 끝난다)' },
};

async function api(method, body) {
  const response = await fetch(`${process.env.HIVE_APP_API.replace(/\/+$/, '')}/v1/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.HIVE_APP_TOKEN}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} 실패: HTTP ${response.status} ${(await response.text()).trim()}`);
  return response.json();
}

let channel;
let opening;
let serial = 0;

async function open() {
  if (channel) return channel;
  opening ??= (async () => {
    const opened = await api('core.open', {});
    const current = { id: opened.channel_id, seq: 1, after: 0, waiting: new Map() };
    channel = current;
    void receive(current);
    return current;
  })().finally(() => { opening = undefined; });
  return opening;
}

function drop(current, reason) {
  if (channel === current) channel = undefined;
  for (const waiter of current.waiting.values()) waiter.reject(new Error(reason));
  current.waiting.clear();
}

async function receive(current) {
  try {
    while (channel === current) {
      const got = await api('core.receive', { channel_id: current.id, after: current.after, wait: 25 });
      for (const { seq, line } of got.lines ?? []) {
        current.after = seq;
        const reply = JSON.parse(line);
        const waiter = current.waiting.get(reply.id);
        current.waiting.delete(reply.id);
        if (reply.ok) waiter?.resolve(reply.result);
        else waiter?.reject(new Error(reply.error));
      }
      if (got.closed) return drop(current, `코어 통로가 닫혔다: ${got.reason ?? ''}`);
    }
  } catch (error) {
    drop(current, error.message);
  }
}

async function run(name, args) {
  if (name === 'probe.stop') {
    const current = channel;
    if (!current) return { closed: false };
    drop(current, '통로를 닫았다');
    await api('core.close', { channel_id: current.id });
    return { closed: true };
  }
  const current = await open();
  const id = ++serial;
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      current.waiting.delete(id);
      reject(new Error('코어가 55초 안에 답하지 않았다'));
    }, 55000);
    current.waiting.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
  reply.catch(() => {});
  const line = JSON.stringify({ id, action: name.slice('probe.'.length), args });
  const sent = await api('core.send', { channel_id: current.id, seq: current.seq, lines: [line] });
  current.seq = sent.next;
  if (sent.closed) drop(current, `코어 통로가 닫혔다: ${sent.reason ?? ''}`);
  return reply;
}

// 통로의 번호가 엇갈리지 않게 동작은 하나씩 한다.
let queue = Promise.resolve();
const oneByOne = (task) => {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
};

async function handle({ id, method, params }) {
  if (id === undefined) return;
  const answer = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  if (method === 'initialize') {
    return answer({
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'desktop-probe', version: '0.1.0' },
    });
  }
  if (method === 'ping') return answer({});
  if (method === 'tools/list') {
    return answer({
      tools: Object.entries(ACTIONS).map(([name, action]) => ({
        name,
        description: action.description,
        inputSchema: { type: 'object', properties: action.properties ?? {}, required: action.required ?? [] },
        annotations: { readOnlyHint: action.read === true },
      })),
    });
  }
  if (method === 'tools/call') {
    try {
      if (!ACTIONS[params.name]) throw new Error('없는 동작');
      const result = await oneByOne(() => run(params.name, params.arguments ?? {}));
      return answer({ content: [{ type: 'text', text: JSON.stringify(result) }] });
    } catch (error) {
      return answer({ content: [{ type: 'text', text: error.message }], isError: true });
    }
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: '모르는 메서드' } })}\n`);
}

createInterface({ input: process.stdin })
  .on('line', (line) => { if (line.trim()) void handle(JSON.parse(line)); })
  .on('close', () => process.exit(0));
