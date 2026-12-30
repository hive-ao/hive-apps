#!/bin/bash
# 손(DesktopHand.app)을 만들어 고정 식별자와 로그인 키체인의 인증서로 서명한다.
#
# 사용: hand/build.sh <출력 폴더> [빌드 표]
#
# 서명이 안 되면 실패로 끝난다. ad-hoc 서명은 빌드마다 macOS 가 다른 앱으로 보므로
#
# @author Seok Kyun. Choi.
# @since 2026-12-31
# 권한 실측이 거짓이 된다. 인증서는 만들지 않는다.
set -euo pipefail

OUT="${1:?사용: build.sh <출력 폴더> [빌드 표]}"
STAMP="${2:-dev}"
CERT_NAME="${HAND_CERT_NAME:-hive-local-codesign}"
IDENT="com.hive-ao.desktop-hand"
SRC="$(cd "$(dirname "$0")" && pwd)"

[ "$(uname -s)" = "Darwin" ] || { echo "build: macOS 에서만 만든다" >&2; exit 1; }
[[ "$STAMP" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "build: 빌드 표는 영문·숫자·._- 만 쓴다" >&2; exit 1; }
security find-certificate -c "$CERT_NAME" >/dev/null 2>&1 \
  || { echo "build: 인증서 $CERT_NAME 이 키체인에 없다" >&2; exit 1; }

APP="$OUT/DesktopHand.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$SRC/Info.plist" "$APP/Contents/Info.plist"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
echo "let buildStamp = \"$STAMP\"" > "$WORK/Stamp.swift"

swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" \
  -o "$APP/Contents/MacOS/DesktopHand" "$SRC"/Sources/*.swift "$WORK/Stamp.swift"

codesign --force --sign "$CERT_NAME" --identifier "$IDENT" "$APP"
codesign --verify --strict "$APP"
echo "서명: $IDENT ($CERT_NAME) $APP"
