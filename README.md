# hive-apps

[하이브](https://github.com/hive-ao/hive) 앱 묶음을 만드는 저장소다. 본체(엔진·라이브러리)는 각 공개 저장소가 갖고, 여기는 그 릴리스를 고정한 태그로 받아 설명 파일·시작 스크립트·하이브 전용 코드를 얹는다.

| 앱 id | 폴더 | 본체 | 태그 |
|---|---|---|---|
| `autocastify-video` | [apps/autocastify-video](apps/autocastify-video) | autocastify/autocastify-video | `video-v*` |
| `web-crawler` | [apps/web-crawler](apps/web-crawler) | autocastify/autocastify-crawler | `web-crawler-v*` |
| `composer` | [apps/composer](apps/composer) | 없음(여기가 본체다) | `composer-v*` |

## 설치

```bash
hivectl app install --from github:hive-ao/hive-apps --app autocastify-video --tag-prefix video-v
hivectl app install --from github:hive-ao/hive-apps --app web-crawler --tag-prefix web-crawler-v
hivectl app install --from github:hive-ao/hive-apps --app composer --tag-prefix composer-v
```

🔴 태그를 직접 적지(`@태그`) 않는다 — 접두가 저장되지 않아 `app update`가 다른 앱의 릴리스를 따라간다. 업데이트는 `hivectl app update <id>`.

영상 편집기는 `ffmpeg`(`ffprobe` 포함)와 node, 웹수집기는 node와 Chrome, 작곡은 node가 있어야 한다. 영상 묶음은 darwin-arm64·linux-amd64뿐이고, 워커에서 렌더하려면 그 워커에 편집기 코어를 깐다(`hivectl app core install autocastify-video --worker <이름>`, 워커에는 `ffmpeg`가 있어야 한다).

영상 편집기 채팅에 쓸 모델 API 키는 하이브의 「설정 › 하이브 › 키」에서 영상 편집기 앱 범위에 `VIDEO_EDITOR_API_KEY`로 넣는다. 키를 넣거나 바꾼 뒤에는 앱을 다시 시작해야 쓰인다. 키가 없어도 미리보기·렌더·MCP는 그대로 된다.

작곡은 설치한 뒤 하이브 작곡 화면의 옆 대화에 「잔잔한 피아노곡, 후렴은 밝게」처럼 시키면 곡이 생긴다.

## 새 버전 내기

1. 본체 저장소에서 태그를 달아 릴리스한다.
2. 그 앱의 `upstream.env`를 새 태그로 올리고 커밋한다(웹수집기는 `./fetch-upstream.sh && pnpm install`로 잠금 파일도).
3. 여기서 `video-v<버전>`·`web-crawler-v<버전>` 태그를 단다.

작곡은 본체와 `upstream.env`가 없어 `composer-v<버전>` 태그만 단다.
