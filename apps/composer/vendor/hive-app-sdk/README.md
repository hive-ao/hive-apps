# 하이브 앱 SDK (TypeScript)

하이브 앱을 stdio MCP 서버로 열고 앱 API(`notify`)를 부르는 얇은 층. 계약은 `docs/design-apps.md` §5~§7.

- `defineApp({id, actions}).start()` — 앱 동작을 MCP 도구로 낸다. `write: true`면 쓰기 동작 표시(설명 파일 `actions_write`에도 적는다).
- `hive.notify({title, body, level})` — `HIVE_APP_API`·`HIVE_APP_TOKEN`으로 `POST /v1/notify`.
- `hive.mcp.tools(서버)`·`hive.mcp.call(서버, 도구, 인자)`·`hive.mcp.result(결정 id)` — 설명 파일 `mcp`에 적은 MCP를 하이브를 거쳐 부른다(`mcp.tools`·`mcp.call`·`mcp.result`, 권한 `mcp`). 읽기 도구는 바로, 쓰기 도구는 `pending`+`decision_id`로 사람 「한다」 뒤 실행된다. 사람이 카드 단추를 눌러 부른 쓰기 동작은 `handler(args, ctx)`의 `ctx.press`를 `hive.mcp.call(서버, 도구, 인자, { press: ctx.press })`에 실으면 그 쓰기 한 번은 결정 없이 바로 실행된다(싣지 않으면 지금대로 묻는다).
- `on_decision {decision_id, answer}` — `decision.raise`(권한 `decision.raise`)로 연 결정이 닫히면 하이브가 부르는 앱 동작(가졌을 때만). **「한다」로 시작하는 `answer`만 사람의 허락이다.** 사람의 답 없이 닫히면 `답 없음 — 사람의 답 없이 닫혔다`가 온다 — 하지 않고 기다림만 끝낸다.
- `hive.mcp.status(서버)` — 이 앱의 연결 상태(`connected`·`none`·`expired`·`disconnected`)와 쓰는 연결 이름·계정 표시(`mcp.status`). 하이브가 앱마다 고른 계정을 기억해 `profile` 없이 부른 호출에 넣는다. 화면은 `ui`의 `mcpConnection`·`useMcpProfile`·`disconnectMcp`로 묻고 바꾸고 끊는다.
- `hive.mcp.services()` — 사람이 이 앱에 연결할 수 있는 서비스(이름·제목·설명·상태, `mcp.services`). `mcp`에 적지 않은 서비스는 `openMcpConnect`를 부르면 하이브가 사람에게 한 번 묻고 허락한 것만 부를 수 있다. 끊으면(`disconnectMcp`) 허락도 사라진다.
- `hive.mcp.read(서버, 도구, 인자)` — 읽기 도구만 부른다(`mcp.read`). 읽기가 아니면 403이고 쓰기는 `hive.mcp.call`이다.
- `hive.mcp.profiles(서버)` — 그 MCP의 계정(연결) 이름과 기본 표시(`mcp.profiles`, 권한 `mcp`). 한 서비스에 계정이 여럿이면(예: 구글 계정 둘) 계정마다 도구의 `profile` 인자에 넣어 돌려 읽고, 결과 줄에 계정 이름(`account`)을 단다. 연결을 여럿 두지 않으면 빈 목록 — `profile` 없이 부른다. 값(키·토큰)은 오지 않는다.
- `hive.web.lookup({question, url?, turn})` → `{id}` · `hive.web.get(id)` — 하이브가 웹에서 찾아 답하고 결과를 앱 전용 세션에 넣는다(`web.lookup`·`web.lookup.get`, 권한 `web.lookup`). `turn`은 전용 세션이 사람 글로 시작한 차례에 부른 동작의 `ctx.turn`이다(한 번만). 계약은 `docs/design-apps.md` §7.2.
- `longJob(제목, 함수)` · `jobStatusAction()` — 60초 넘을 수 있는 일: 작업 id를 바로 돌려주고 끝·실패를 notify로 알린다.
- 날짜로 지울 수 있는 데이터 — 설명 파일 `hive-app.json`에 `cleanup: [{"id":"results","label":"수집 결과","unit":"수집","keeps":"…","preview":"cleanup_preview","purge":"cleanup_purge"}]`를 적으면 설정 › 데이터 정리에 종류로 보인다(적지 않으면 안 보인다). 두 동작은 `{before, after?}`(RFC3339 — `before` 제외, `after` 포함)를 받아 `{items, bytes}`를 돌려주고, `purge`(`write: true`)는 `preview`가 센 것만 지운다. 무엇을 남길지와 세는 법은 앱이 정한다.
- 앱의 대화를 전용 세션 하나로 — 설명 파일을 `"contract": 2`로 올리고 `"session": {"directive": "assistant/directive.md"}`를 적는다. 그 세션은 이 지침 파일만 싣고 앱 화면에서 사람이 연다(`contract: 1`은 적을 수 없다). 도구 막기가 들어가기 전에는 열리지 않는다.
- `dataDir()` — 앱이 쓰는 유일한 폴더(`HIVE_APP_DATA`).
- 화면(`ui`) 앱의 채팅 화면 — 하이브가 같은 출처로 내는 채팅 부품 `/app-kit/chat.js`·`/app-kit/chat.css`의 `mount(el, {onSend, …})`로 그린다(말풍선·카드 틀·빠른 단추·입력줄이 하이브 세션 채팅과 같은 kit 부품). 카드는 **앱 결과 카드** 꼴(`list`·`detail`·`draft`·`notice`·`result`·`error`·`connect`, 정본 `pkg/relay/app.go` `AppCard`)의 JSON을 그대로 줄에 넣고 단추는 `onCardAction`으로 받아 `chat.setCard(…)`로 갱신한다(꼴에 없는 카드만 `chat.card()`로 몸을 직접 채운다). 채팅 마크업·kit 스타일 사본을 직접 두지 않는다. 로그인이 필요하면 `connect` 카드(`server`·`services`·`profile`·`name`·`lines`·`note`, 풀렸으면 `state: "expired"`, 쓰는 계정을 두고 하나 더하면 `add: true`)를 읽기 동작의 답으로 낸다 — 타일 세션 채팅의 `hive-view app-result` 카드에서 사람이 단추를 눌러 로그인하고, 연결되면 그 읽기를 다시 부른다(앱 채팅 부품 안에서는 단추가 막힌다). `import('/app-kit/chat.js')`가 실패하면(옛 하이브) 화면에 알린다. 계약·API는 `docs/design-apps.md` §2.3.
- 화면(`ui`) 앱의 대화 맥락 — 하이브가 앱 화면 옆에 공통 대화 패널을 두고, 앱 화면은 `@hive/app-sdk/ui`의 `sendChatContext(text, items?)`(= `window.parent.postMessage({type:"hive.chat-context", text, items?})`)로 **지금 맥락만** 알린다(바뀔 때마다 부르면 하이브가 마지막 값을 쥔다). 사람이 패널에서 세션에 말을 보낼 때 「앱: <앱 id>(<이름>) · <맥락>」 줄이 말 앞에 붙고(바뀐 것만) 세션이 `hivectl app call`로 그 앱을 부린다. 앱 화면 안에 세션을 끼우지 않는다. 계약은 `docs/design-apps.md` §2.4.
- `template/` — 새 앱이 복사해 시작하는 틀(`package.json`의 `__SDK__`를 이 폴더 경로로 바꾼다). `npm run bundle`이 이 PC용 묶음 `release/<id>-<os>-<arch>.zip`+`.sha256`을 만들고, `.github/workflows/release.yml`이 태그를 달면 OS별로 만들어 릴리스에 올린다 — 사용자는 `hivectl app install --from github:<owner>/<repo>`로 빌드된 묶음을 받는다(폴더 설치는 하이브 개발 빌드에서 앱을 만들 때만).

시험: `npm test` — 가짜 호스트(`test/fakehost.ts`)가 앱을 자식 프로세스로 띄워 `initialize`·`tools/list`·`tools/call`을 보내고, 가짜 앱 API 서버가 `notify` 요청의 경로·Bearer 토큰·본문을 확인한다. 예제 `examples/apps/timer`도 함께 빌드해 시험한다.
