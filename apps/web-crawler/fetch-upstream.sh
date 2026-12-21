#!/usr/bin/env bash
# upstream.env의 태그를 upstream/에 받는다(git 추적 안 함). UPSTREAM_URL을 주면 그 저장소에서 받는다(로컬 확인용).
set -euo pipefail
cd "$(dirname "$0")"
. ./upstream.env
url="${UPSTREAM_URL:-https://github.com/$UPSTREAM_REPO.git}"
ref="${UPSTREAM_REF:-$UPSTREAM_TAG}"
rm -rf upstream
git clone -q --depth 1 --branch "$ref" "$url" upstream
rm -rf upstream/.git
