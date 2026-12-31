#!/usr/bin/env node
/**
 * 데스크톱 재생기의 코어. 표준 입출력으로 콘솔과 JSON 을 한 줄씩 주고받고 손을 부린다.
 * 입력이 닫히면 손도 끝난다. 파일 이름은 바꾸지 않는다 — 손이 제 옆의 core.mjs 만 상대로 받는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createEngine } from './engine.mjs';
import { createHand } from './hand.mjs';

let engine;
const hand = createHand({
  app: join(dirname(fileURLToPath(import.meta.url)), 'DesktopHand.app'),
  onEscape: () => engine.escape(),
});
engine = createEngine({ hand, send: (message) => process.stdout.write(`${JSON.stringify(message)}\n`) });

async function quit() {
  engine.close();
  await hand.close();
  process.exit(0);
}
process.on('SIGTERM', quit);
process.on('SIGINT', quit);

createInterface({ input: process.stdin })
  .on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    void engine.receive(message);
  })
  .on('close', quit);
