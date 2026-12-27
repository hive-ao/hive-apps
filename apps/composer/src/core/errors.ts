/**
 * 곡을 다루다 나는 오류. 글은 그대로 AI와 화면에 보인다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
export class BadInput extends Error {}

export class NotFound extends Error {}

/** 고치려던 판이 지금 판이 아니다. */
export class StaleVersion extends Error {
  constructor(
    readonly base: number,
    readonly current: number,
  ) {
    super(`base_version ${base}은 지금 판이 아니다 — 지금 판은 ${current}이다. 곡을 다시 읽고 base_version ${current}으로 고친다.`);
  }
}
