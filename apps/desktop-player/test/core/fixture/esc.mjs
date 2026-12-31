/**
 * 둘째 손으로 시험 창에 Esc 를 하나 보낸다. 둘째 인자는 그 손 옆의 core.mjs 다(손이 상대를 그것으로 가른다).
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import { dirname, join } from 'node:path';

const core = process.argv[2];
const { createHand } = await import(join(dirname(core), 'hand.mjs'));
const hand = createHand({ app: join(dirname(core), 'DesktopHand.app'), onEscape: () => {} });
try {
  console.log(JSON.stringify(await hand.send('post_key', { key: 'esc', fixture: true })));
} finally {
  await hand.close();
}
