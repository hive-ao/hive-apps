#!/bin/bash
# 실측용 앱의 설치 폴더를 만든다(하이브 개발 빌드의 폴더 설치용).
#
# 사용: probe/make-install.sh [빌드 표]
#
# @author Seok Kyun. Choi.
# @since 2026-12-31
# 뒤이어: hivectl app install <찍힌 폴더> [--replace]
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
OUT="$SRC/build/desktop-probe"
ARCH="$(uname -m)"
[ "$ARCH" = "x86_64" ] && ARCH=amd64
CORE="$OUT/core/darwin-$ARCH"

rm -rf "$OUT"
mkdir -p "$CORE"
cp "$SRC/hive-app.json" "$SRC/server.mjs" "$OUT/"
cp "$SRC/core.mjs" "$CORE/"
"$SRC/../hand/build.sh" "$CORE" "${1:-dev}"
echo "$OUT"
