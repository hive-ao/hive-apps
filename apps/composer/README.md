# 작곡 (`composer`)

말로 시키면 하이브의 AI가 곡을 쓰고, 앱 화면에서 듣고 고치고 저장하는 하이브 앱이다. 설계는 [docs/design-composer.md](../../docs/design-composer.md).

하이브 세션은 `guide` 동작을 먼저 읽고 곡을 쓰고 고친다. 화면에서는 재생하고, 음표를 끌어 고치고, 판을 되돌리고, MIDI·WAV로 내려받는다. 곡을 쓰는 것은 옆 대화의 세션이다.

## 빌드·시험

node 22 이상과 python3가 필요하다. 브라우저 시험은 설치된 Chrome을 쓴다.

```bash
npm ci
npm run typecheck
npm test          # 묶음(dist/release/)을 만들고 풀어서 시험한다
```

## vendor/hive-app-sdk

CI에 하이브가 없어 빌드된 하이브 앱 SDK를 커밋해 둔다. 손으로 고치지 않는다. 새로 받을 때는 `hivectl app sdk --json`의 `sdk_dir`를 복사한 곳에서 `npm install && npm run build` 하고 `package.json`·`README.md`·`dist/src/`를 옮긴다.

## 릴리스

`composer-v*` 태그를 밀면 GitHub Actions가 `composer-<os>-<arch>.zip`을 릴리스에 올린다. 앱 버전은 태그에서 온다.
