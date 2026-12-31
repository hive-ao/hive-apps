/**
 * 데스크톱 재생기의 콘솔. 앱 동작을 표준 입출력 MCP 로 낸다. 폴더 설치에 npm install 이 필요 없게 node 만으로 돈다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { createInterface } from 'node:readline';
import { createActions } from './actions.mjs';
import { api } from './api.mjs';
import { startScreen } from './screen.mjs';

const actions = createActions({
  api,
  dataDir: process.env.HIVE_APP_DATA,
  idleMs: Number(process.env.DESKTOP_PLAYER_IDLE_MS) || undefined,
});

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function handle({ id, method, params }) {
  if (id === undefined) return;
  if (method === 'initialize') {
    return send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'desktop-player', version: '0.1.0' } } });
  }
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') {
    return send({
      id,
      result: {
        tools: Object.entries(actions).map(([name, action]) => ({
          name,
          description: action.description,
          inputSchema: { type: 'object', properties: action.properties ?? {}, required: action.required ?? [] },
          annotations: { readOnlyHint: action.write !== true },
        })),
      },
    });
  }
  if (method === 'tools/call') {
    try {
      if (!Object.hasOwn(actions, params.name)) throw new Error('없는 동작');
      const action = actions[params.name];
      const args = params.arguments ?? {};
      for (const name of action.required ?? []) if (args[name] === undefined) throw new Error(`${name} 이 필요하다`);
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(await action.run(args)) }] } });
    } catch (error) {
      return send({ id, result: { content: [{ type: 'text', text: error.message }], isError: true } });
    }
  }
  return send({ id, error: { code: -32601, message: '모르는 메서드' } });
}

const port = Number(process.env.HIVE_APP_PORT);
if (port) await startScreen({ port, origin: process.env.HIVE_APP_ORIGIN, actions, api });

createInterface({ input: process.stdin })
  .on('line', (line) => { if (line.trim()) void handle(JSON.parse(line)); })
  .on('close', () => process.exit(0));
