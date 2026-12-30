#!/usr/bin/env bash
# 영상 편집기 앱 묶음을 만든다 — 엔진 릴리스(upstream.env의 태그)를 받아 앱 설명 파일·시작 스크립트를 얹는다.
# 결과: 저장소 루트 dist/autocastify-video-<GOOS>-<GOARCH>.zip(콘솔)·.core.zip(워커의 코어)과 각 .sha256.
# 폴더 설치(개발 빌드)용으로 dist/autocastify-video-<GOOS>-<GOARCH>/(안에 core/<GOOS>-<GOARCH>/)를 남긴다.
# 사용법: package.sh <GOOS> <GOARCH> [버전]   — ENGINE_ARCHIVE를 주면 릴리스 대신 그 tar.gz를 쓴다(로컬 확인용).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
goos="$1"
goarch="$2"
. "$here/upstream.env"
version="${3:-${UPSTREAM_TAG#v}}"

name="autocastify-video-$goos-$goarch"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stage="$root/dist/$name"
rm -rf "$stage"
mkdir -p "$stage/scripts" "$root/dist"

asset="autocastify-video-engine-$goos-$goarch.tar.gz"
if [ -n "${ENGINE_ARCHIVE:-}" ]; then
  cp "$ENGINE_ARCHIVE" "$work/$asset"
else
  base="https://github.com/$UPSTREAM_REPO/releases/download/$UPSTREAM_TAG"
  curl -fsSL -o "$work/$asset" "$base/$asset"
  curl -fsSL -o "$work/$asset.sha256" "$base/$asset.sha256"
  (cd "$work" && { command -v sha256sum >/dev/null && sha256sum -c "$asset.sha256" || shasum -a 256 -c "$asset.sha256"; })
fi
tar -xzf "$work/$asset" -C "$stage"

python3 -I - "$here/hive-app.json" "$stage/hive-app.json" "$version" <<'PY'
import json, sys
src, dst, version = sys.argv[1:4]
manifest = json.load(open(src, encoding="utf-8"))
manifest["version"] = version
json.dump(manifest, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
cp "$here/hive-app.sh" "$here/core-link.mjs" "$here/editor-key.mjs" "$stage/scripts/"
chmod 755 "$stage/scripts/hive-app.sh" "$stage/bin/video"

python3 -I "$root/scripts/zip-bundle.py" "$stage" "$root/dist/$name.zip"

core="$stage/core/$goos-$goarch"
mkdir -p "$core/bin"
cp "$here/core.sh" "$core/core.sh"
cp "$stage/bin/video" "$core/bin/video"
chmod 755 "$core/core.sh" "$core/bin/video"
python3 -I "$root/scripts/zip-bundle.py" "$core" "$root/dist/$name.core.zip"
