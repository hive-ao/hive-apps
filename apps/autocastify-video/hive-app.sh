#!/usr/bin/env bash
# 하이브 앱 시작 스크립트 — 하이브가 주는 환경 값을 엔진의 일반 설정(VIDEO_*)으로 잇고 stdio MCP + REST·편집기 화면을 한 프로세스로 띄운다.
# 값이 없으면 엔진 기본값을 쓴다.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -n "${HIVE_APP_DATA:-}" ] && export VIDEO_DATA_DIR="$HIVE_APP_DATA/video-engine"
[ -n "${HIVE_APP_PORT:-}" ] && export VIDEO_PORT="$HIVE_APP_PORT"
[ -n "${HIVE_APP_ORIGIN:-}" ] && export VIDEO_ALLOWED_ORIGINS="$HIVE_APP_ORIGIN"
[ -n "${HIVE_APP_API:-}" ] && export VIDEO_NOTIFY_URL="${HIVE_APP_API%/}/v1/notify"
[ -n "${HIVE_APP_TOKEN:-}" ] && export VIDEO_NOTIFY_TOKEN="$HIVE_APP_TOKEN"
# 하이브 안에서는 콘솔·코어 두 프로세스로 돈다 — 연결 프로그램이 앱 API로 워커의 코어를 잇는다. 밖에서는 한 프로세스다.
unset VIDEO_CORE_COMMAND
if [ -n "${HIVE_APP_API:-}" ]; then
  VIDEO_CORE_COMMAND="$(node -e 'process.stdout.write(JSON.stringify([process.execPath, process.argv[1]]))' "$PWD/scripts/core-link.mjs")"
  export VIDEO_CORE_COMMAND
  # 편집기 채팅의 모델 키 — 본체가 시작할 때만 읽어, 바꾼 키는 앱을 다시 시작해야 쓰인다. 값은 환경 값으로만 넘긴다.
  model_key="$(node "$PWD/scripts/editor-key.mjs" || true)"
  [ -n "$model_key" ] && export VIDEO_EDITOR_API_KEY="$model_key"
  unset model_key
fi
exec bin/video mcp --with-http --base .
