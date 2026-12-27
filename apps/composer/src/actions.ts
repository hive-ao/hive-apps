/**
 * AI가 부르는 앱 동작.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import type { Action } from "@hive/app-sdk";

export const actions: Record<string, Action> = {
  guide: {
    description: "작곡 안내 — 곡을 쓰기 전에 먼저 읽는다",
    handler: () => "작곡 앱은 아직 틀만 있다 — 곡을 만들거나 고치는 동작이 없다. 화면의 「소리 시험」으로 소리가 나는지만 볼 수 있다.",
  },
};
