# 시나리오 만들기

운영체제 앱의 조작을 시나리오로 남기면 다음부터는 모델 없이 `play` 로 다시 돈다.

## 차례

1. `status` — 권한 두 개가 켜졌는지 본다. 꺼졌으면 `request_permission` 을 두 권한 모두 부르고 사람에게 켜 달라고 한다.
2. `look {app, window?}` — 창의 접근성 이름과 보이는 글자를 읽는다. 메뉴가 필요하면 `menu: true`.
3. 이름도 글자도 없는 대상은 `clip {app, rect, name}` 으로 작은 그림을 남긴다. `rect` 는 창 기준 `{x, y, width, height}`.
4. `scene_try {scenario, scene}` — 저장하기 전에 장면 하나를 해 보고 `play_status` 로 결과를 본다.
5. `scenario_save {scenario}` → `play {id}` → `play_status {run_id}`.

## 허락

`look`·`clip`·`scene_try`·`play` 는 처음이면 `waiting_approval` 과 결정 id 를 돌려준다. 사람이 하이브에서 답한 뒤 같은 동작을 다시 부른다. 답을 대신 넣지 않는다.

- PC 와 앱의 짝마다 한 번
- `writes` 장면이 든 시나리오마다 한 번(동작·받는 사람·대상 앱·그림이 바뀌면 다시)
- 키 이름과 앱의 짝마다 한 번

`grant_list` 로 보고 `grant_revoke` 로 거둔다. 답이 오지 않는 채 남은 기다림도 거두면 다시 묻는다.

## 꼴

```json
{
  "title": "메모 저장",
  "apps": ["com.apple.TextEdit"],
  "scenes": [
    {
      "id": "write",
      "caption": "글을 쓰고 저장한다",
      "app": "com.apple.TextEdit",
      "window": "메모",
      "do": [
        { "do": "type", "target": "role:AXTextArea", "value": "안녕" },
        { "do": "shortcut", "keys": "cmd+s" }
      ],
      "expect": ["text:안녕"]
    }
  ]
}
```

- `do`: `open` `window` `click` `double_click` `right_click` `type` `shortcut` `scroll` `drag` `wait` `read` `key`
- `target`(·`to`): `name:<접근성 이름>`, `role:<역할>`, `role:<역할>[이름]`, `text:<보이는 글자>`, `image:<그림 이름>`. 배열이면 앞에서부터 찾는다. 좌표로는 누르지 않는다.
- `scroll`: `{"do": "scroll", "target": "role:AXScrollArea", "dy": 10}`. `dx`·`dy` 는 움직일 줄 수(수)다. 둘 다 없으면 `dy` 5. `target` 은 없어도 된다.
- `wait`: `{"do": "wait", "seconds": 3}` 은 3초 기다린다(없으면 1초). `{"do": "wait", "target": "text:완료", "seconds": 30}` 은 대상이 보일 때까지 기다리고 `seconds` 가 상한이다(없으면 10초). `seconds` 는 0보다 크고 60 이하인 수다.
- `window`: `{"do": "window", "value": "메모"}`. `value` 는 고를 창 제목의 일부(빈 글은 안 된다). 없으면 장면의 `window` 를 쓴다.
- `expect`: 장면 끝에 있어야 할 대상. `!` 를 붙이면 없어야 한다.
- `writes`: 보내기·지우기·관리자 일처럼 되돌릴 수 없는 장면에 `{"kind": "send|delete|admin", "to": "..."}`. 빠뜨리면 안 된다.
- `rewrite: true`: 검증 재생에서도 그 `writes` 장면을 실제로 한다(보내기 허락이 필요하다).
- `key`: `{"do": "key", "keyName": "DESKTOP_..."}`. 값은 적지 않는다. 값은 사람이 `hivectl key set <이름> --app desktop-player` 로 넣는다.
