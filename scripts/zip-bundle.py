#!/usr/bin/env python3
"""스테이징 폴더를 하이브 앱 묶음(zip + .sha256)으로 묶는다. 고정 시각·실행 비트 유지·심링크 없음.

사용법: zip-bundle.py <스테이징 폴더> <출력 zip>

@author Seok Kyun. Choi.
@since 2026-12-22
"""
import hashlib
import os
import sys
import zipfile

stage, out = sys.argv[1], sys.argv[2]
entries = []
for root, dirs, files in os.walk(stage):
    dirs.sort()
    for f in sorted(files):
        p = os.path.join(root, f)
        if os.path.islink(p):
            sys.exit("심링크는 묶음에 넣지 않는다: " + p)
        entries.append((os.path.relpath(p, stage).replace(os.sep, "/"), p))
# 설명 파일이 맨 위에 온다.
entries.sort(key=lambda e: (e[0] != "hive-app.json", e[0]))
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for arc, p in entries:
        info = zipfile.ZipInfo(arc, date_time=(2020, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = (os.stat(p).st_mode & 0o777) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        with open(p, "rb") as fh:
            z.writestr(info, fh.read())
with open(out, "rb") as fh:
    digest = hashlib.sha256(fh.read()).hexdigest()
with open(out + ".sha256", "w") as fh:
    fh.write(f"{digest}  {os.path.basename(out)}\n")
print(f"묶음: {out} {digest}")
