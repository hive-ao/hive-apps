#!/usr/bin/env bash
# 영상 코어 시작 스크립트 — 하이브가 워커에서 띄운다. HIVE_CORE_MODE=job이면 작업 폴더의 렌더 하나, 아니면 통로로 일을 받는다.
# 엔진이 이 PC에서 안 뜨면 까닭을 사람 말로 낸다. `--check`는 코어를 깔 때 한 번 도는 확인이다.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
video="$here/bin/video"

if ! raw="$("$video" formats 2>&1 >/dev/null)"; then
  why="영상 엔진이 이 PC에서 뜨지 않는다"
  case "$raw" in
    *GLIBC*) why="$why — 이 PC의 glibc가 엔진이 필요한 판보다 낮다" ;;
    *"Exec format error"*|*"cannot execute binary"*) why="$why — 이 PC의 OS·CPU에 맞지 않는 실행 파일이다" ;;
  esac
  why="$why: $(printf '%s' "$raw" | tr '\n\t\r' '   ' | tr -d '\000-\037')"
  json="$(printf '%s' "$why" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  if [ "${1:-}" = "--check" ]; then
    printf '%s\n' "$why"
  elif [ "${HIVE_CORE_MODE:-}" = "job" ]; then
    printf '{"error": {"code": "CORE_UNAVAILABLE", "message": "%s"}}\n' "$json" > result.json
    printf '%s\n' "$why" >&2
  else
    printf '{"type": "unavailable", "message": "%s"}\n' "$json"
  fi
  exit 1
fi

[ "${1:-}" = "--check" ] && exit 0
if [ "${HIVE_CORE_MODE:-}" = "job" ]; then
  # 렌더마다 새 프로세스라 GPU 확인 결과를 일 사이에 남긴다. 그 폴더가 비워지면 다시 잰다.
  [ -n "${HIVE_CORE_DATA:-}" ] && export VIDEO_DEVICE_FILE="$HIVE_CORE_DATA/video-device"
  exec "$video" core --job "$PWD"
fi
VIDEO_CORE_WORK="$PWD/work" exec "$video" core
