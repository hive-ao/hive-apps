# 작곡 앱(`composer`) 설계

말로 시키면 하이브 세션이 곡을 쓰고, 앱 화면에서 듣고 고치고 저장한다. 하이브 앱 하나로 끝난다.

- 작곡하는 두뇌는 하이브 공통 대화 패널의 세션이다. 앱에 AI 연결이나 채팅을 짜지 않는다.
- 소리는 앱 화면(브라우저)의 Web Audio가 만든다. 유료 음악 서비스와 음악 생성 모델은 쓰지 않는다.
- 노래(사람 목소리)는 범위가 아니다. 가사는 글로만 적어 둔다.

화면 시안: [wireframes/composer.html](wireframes/composer.html)

## 1. 구조

```mermaid
flowchart LR
  S["하이브 세션"] -->|"hivectl app call composer"| A["actions.ts<br>동작"]
  U["앱 화면<br>src/ui"] -->|"상대 경로 ui/…"| H["http.ts<br>화면 서버"]
  A --> C["core/<br>곡·검사·판·MIDI"]
  H --> C
  C --> D["HIVE_APP_DATA/songs"]
  C -->|"바뀜 알림(SSE)"| U
  U -->|"sendChatContext"| P["하이브 대화 패널"]
  U --> W["ui/audio<br>Web Audio · WAV"]
```

| 폴더(`apps/composer/`) | 갖는 것 |
|---|---|
| `src/core/` | 곡 형식·검사·판 저장·MIDI. 하이브도 브라우저도 모른다 |
| `src/actions.ts` | AI가 부르는 동작. `core`를 부르기만 한다 |
| `src/http.ts` | 화면 파일·곡 API·SSE. `HIVE_APP_PORT`에서만 듣는다 |
| `src/ui/audio/` | 재생 엔진·악기·WAV 렌더 |
| `src/ui/` | 화면. React 없이 TypeScript로 짠다 |
| `samples/` | 줄인 악기 음원과 이용 조건 |
| `vendor/hive-app-sdk/` | 빌드된 하이브 앱 SDK 사본(`file:` 의존). CI에서 하이브 없이 빌드하려고 둔다 |

React를 쓰지 않는 까닭: 하이브 kit은 React 부품을 앱에 배포하지 않고, 화면의 대부분이 캔버스다. 색·글꼴·밝기는 같은 출처인 부모 문서의 토큰을 읽어 따라간다. 부모를 못 읽으면 기본 색을 쓴다.

## 2. 곡 형식

```ts
type Note = [start: number, dur: number, pitch: number, vel: number]; // 박(4분음표=1), MIDI 높이, 1~127
interface Song {
  id: string; title: string; version: number;
  bpm: number;                        // 40~240
  meter: [number, number];            // [4,4]
  key: { tonic: string; mode: "major" | "minor" };
  lyrics?: string;
  tracks: { id: string; name: string; role: "melody" | "chords" | "bass" | "drums" | "pad";
            instrument: string; volume: number; muted: boolean }[];
  sections: { id: string; name: string; bars: number;
              bpm?: number; key?: Song["key"];   // 비우면 곡의 값
              borrowed?: number[];               // 일부러 쓴 조 밖 음이름(0~11)
              notes: Record<string, Note[]> }[]; // 트랙 id → 음표
}
```

- 음표 시작은 **구간 처음부터** 센다. 그래서 한 구간을 고치거나 길이를 바꿔도 다른 구간의 데이터는 바뀌지 않는다.
- 빠르기는 구간마다 달리 둘 수 있다. 「후렴만 더 빠르게」를 다른 구간을 건드리지 않고 하기 위해서다.
- 음표를 짧은 배열로 두는 것은 AI가 읽고 쓰는 글자 수를 줄이기 위해서다.
- 한 트랙에서 같은 높이의 음표는 겹칠 수 없다. MIDI에 담을 수 없어 저장할 때 거절한다.

## 3. 판

- `songs/<곡 id>/<판 번호>.json`. 한 번 쓴 판은 고치지 않는다. 임시 파일에 쓰고 이름을 바꾼다.
- 고치는 호출은 `base_version`을 싣는다. 지금 판과 다르면 거절하고 지금 판 번호를 돌려준다. 화면과 AI가 동시에 고쳐도 덮어쓰지 않는다.
- 되돌리기는 옛 판의 내용으로 **새 판**을 만든다. 되돌리기도 되돌릴 수 있다.

## 4. 동작

| 동작 | 하는 일 |
|---|---|
| `guide` | 작곡 안내 — 곡 형식, 악기와 음역, 검사 규칙, 권하는 순서, 짧은 예 |
| `song_list` · `song_read` | 목록 · 읽기(`section_id`·`track_id`·`version`으로 좁힌다) |
| `song_create` | 새 곡(구간·음표를 한 번에 실을 수 있다) |
| `song_update` | 곡 정보·트랙·구간의 더하기·빼기·순서 |
| `section_write` | 구간 하나의 음표·길이·빠르기·조. 실은 트랙만 바꾼다 |
| `song_check` | 검사 |
| `song_versions` · `song_revert` | 판 목록 · 되돌리기 |
| `song_delete` | 곡 지우기 — **쓰기 동작** |

- 🔴 `actions_write`에는 `song_delete`만 적는다. 나머지 고치기는 앱 데이터 안에서 끝나고 앞 판이 늘 남는다. 쓰기로 표시하면 하이브가 고칠 때마다 사람 허락을 물어 「말로 고친다」가 성립하지 않는다.
- 곡을 바꾸는 동작은 모두 검사 결과를 함께 돌려준다.

## 5. 검사

AI는 소리를 못 들으므로 검사가 귀를 대신한다. 결과는 구간·트랙·마디·박을 짚는 글이다.

| 규칙 | 수준 | 기준 |
|---|---|---|
| 박자 넘침 | 오류 | 시작이 0보다 작거나, 끝이 구간 길이(마디 수 × 한 마디 박)를 넘는다 |
| 음역 이탈 | 오류 | 악기의 음역 밖. 드럼은 정해진 타악기 번호 밖 |
| 빈 구간 | 오류 | 구간에 음표가 하나도 없다 |
| 조 이탈 | 오류 | 드럼이 아닌 트랙의 음이 그 구간의 음계에도 `borrowed`에도 없다. 단조는 화성·가락 단음계의 6·7음을 받는다 |
| 지나친 되풀이 | 주의 | 멜로디에서 같은 마디가 잇달아 4번을 넘는다 |

오류가 0이면 「통과」다.

## 6. 소리

- 재생: 짧은 간격으로 앞쪽 음표만 `AudioContext` 시계에 예약한다. 화면 그리기와 소리 시각을 섞지 않는다.
- 첫 소리는 사람이 재생 단추를 누른 그 처리 안에서 `resume()`한다(브라우저 자동 재생 제한).
- 악기: 피아노·비브라폰·하프·드럼은 음원, 베이스·패드·리드는 합성이다.
- 음원은 [VCSL](https://github.com/sgossner/VCSL)(CC0 1.0)만 쓴다. 필요한 음만 골라 모노·스테레오 mp3로 줄이고, 원본 커밋과 파일 이름·이용 조건을 `samples/LICENSE.md`에 적는다. 음원 합계는 8MB 안쪽이다.
- WAV는 같은 악기 그래프를 `OfflineAudioContext`로 돌려 만든다(44.1kHz·16비트·스테레오). 듣는 소리와 저장한 소리가 갈리지 않게 하기 위해서다.
- MIDI는 `core`가 만든다(형식 1, 구간 빠르기는 템포 이벤트).

버린 안: Salamander 피아노(CC BY — 출처 표시 의무가 따라붙는다), 공개 음악 생성 모델(약 10GB, 음 단위로 못 고친다).

## 7. 화면과 하이브 사이

- 요청은 상대 경로만 쓴다. 하이브가 `/apps/composer/` 접두를 떼고 넘긴다.
- 고른 곡·구간·트랙이 바뀔 때마다 `sendChatContext(글, [song_id=…, section_id=…, track_id=…])`를 부른다.
- 세션이 곡을 고치면 SSE로 알려 화면이 새 판을 바로 보인다. 재생 중이면 다음 구간 경계에서 새 판으로 넘어간다.
- 화면에서 고친 음표는 저장이 끝나기 전에 옛 판을 읽은 답이 와도 고른 채로 남는다. 고르기가 풀리면 고치기 단추를 잇달아 누를 수 없다.

## 8. 릴리스

태그 `composer-v*`를 밀면 묶음 `composer-<os>-<arch>.zip`이 릴리스에 올라간다. node만으로 돌아 OS마다 내용이 같다. 화면이 있는 앱이라 첫 설치는 사람만 한다. 새 판은 `hivectl app update composer`로 받고, `ONLY_PERSON_MAY`로 거절되면 다른 세션에 넘기지 않고 사람이 실행한다.
