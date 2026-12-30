# hive-apps — AI 작업 지침

- 여기는 하이브 앱의 **어댑터와 묶음**만 둔다. 엔진·라이브러리를 고치려면 본체 저장소를 고치고 릴리스한 뒤 `upstream.env`를 올린다. 받아 둔 `upstream/`은 고치지 않는다. 예외는 `apps/composer`와 `apps/desktop-player`다 — 본체 저장소가 따로 없어 앱 전체가 여기 있다(설계 `docs/design-composer.md`, `docs/design-desktop-player.md`).
- 🔴 공개 저장소다 — 개인 경로·자격증명·작업 기록을 넣지 않는다.
- 브랜치: `develop`에서 개발한다. `main`은 병합 전용이다.
- 태그는 앱별 접두(`video-v`·`web-crawler-v`·`composer-v`)로 단다. 태그를 밀면 GitHub Actions가 릴리스를 만든다.
- 앱 id(`autocastify-video`·`web-crawler`·`composer`)는 바꾸지 않는다 — 하이브 자동화 흐름이 id로 부른다.
