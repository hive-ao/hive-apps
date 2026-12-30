#!/usr/bin/env node
// 편집기 채팅의 모델 키를 하이브 앱 API로 읽어 표준 출력에 낸다 — `hive-app.sh`가 받아 콘솔의 환경 값으로만 준다. 설계: docs/design-video.md 6절.
// 못 읽어도 끝 코드는 0이고 아무것도 내지 않는다(앱은 뜬다). 🔴 키 값과 응답 본문은 표준 오류에 쓰지 않는다.
// @author Seok Kyun. Choi.
// @since 2026-12-31
const NAME = "VIDEO_EDITOR_API_KEY";
const TIMEOUT_MS = 3000;

const why = (m) => console.error(`editor-key: ${NAME}를 읽지 못했다 — ${m}. 채팅 말고는 그대로 된다`);

try {
  const res = await fetch(`${process.env.HIVE_APP_API.replace(/\/+$/, "")}/v1/keys.read`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.HIVE_APP_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ names: [NAME] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) why(`HTTP ${res.status}`);
  else {
    const value = (await res.json()).values?.[NAME];
    if (typeof value === "string" && value) process.stdout.write(value);
  }
} catch (e) {
  // 해석 오류 글에는 본문 조각이 실릴 수 있어 종류만 적는다.
  why(e.name === "TimeoutError" ? "하이브가 답하지 않는다" : e.name);
}
