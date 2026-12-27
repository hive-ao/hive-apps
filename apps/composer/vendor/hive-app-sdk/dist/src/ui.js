// 하이브 앱 SDK — 앱 화면(브라우저)용 도우미. 노드 쪽 `index.ts`와 달리 브라우저에서 불러도 된다(노드 모듈을 쓰지 않는다).
//   openMcpConnect(server, options?) : 이 MCP를 연결한다 — 로그인은 창 없이, 키만 되는 MCP는 하이브 폼으로(docs/design-apps.md §7.3)
//   sendChatContext(text, items?) : 하이브 대화 패널에 이 화면의 「지금 맥락」을 알린다(docs/design-apps.md §2.4)
/**
 * 앱 화면이 하이브에 이 MCP의 연결을 청한다. 로그인 방식이 있는 MCP는 하이브가 창을 그리지 않고 로그인만 시작하며
 * (`onStatus`로 waiting이 온다), 없는 MCP는 하이브 셸이 키 폼을 연다. 값은 앱을 거치지 않는다. 서버 이름은 설명 파일
 * `mcp`에 적은 것과 `mcp.services`의 것(처음이면 하이브가 사람에게 먼저 묻는다)만 된다. 끝나면 결과로 풀리고, 실패는 거절된다. 하이브 안 iframe(`/apps/<id>/`)에서만 된다.
 */
export function openMcpConnect(server, options = {}) {
    const win = globalThis;
    const parent = win.parent;
    const origin = win.location?.origin;
    if (!parent || !origin || parent === win.self) {
        return Promise.reject(new Error("하이브 화면 안(iframe)에서만 연결할 수 있다"));
    }
    const { profile, services, add, onStatus } = options;
    return new Promise((resolve, reject) => {
        const onMessage = (e) => {
            if (e.origin !== origin || e.source !== parent)
                return;
            const m = e.data;
            if (!m || m.type !== "hive.mcp-connect-result" || m.server !== server)
                return;
            // 더한 계정이 이미 쓰던 계정이면 끝난 답의 profile은 앞 연결 이름이다.
            if (profile && m.profile && m.profile !== profile && !(add && m.status === "connected"))
                return;
            onStatus?.(m);
            if (m.status === "waiting")
                return;
            win.removeEventListener("message", onMessage);
            if (!m.status || m.status === "failed")
                reject(new Error(m.error || "연결하지 못했다"));
            else
                resolve(m.status);
        };
        win.addEventListener("message", onMessage);
        parent.postMessage({ type: "hive.open-mcp-connect", server, profile, services, add, updates: true }, origin);
    });
}
function sendMcp(type, server, profile) {
    const win = globalThis;
    const parent = win.parent;
    const origin = win.location?.origin;
    if (!parent || !origin || parent === win.self)
        return false;
    parent.postMessage({ type, server, profile, updates: true }, origin);
    return true;
}
/** 기다리는 로그인의 창을 다시 연다 — 같은 로그인이 이어진다. */
export function reopenMcpConnect(server, profile) {
    return sendMcp("hive.mcp-connect-reopen", server, profile);
}
/** 기다리는 로그인을 취소한다 — `openMcpConnect`는 cancelled로 풀린다. */
export function cancelMcpConnect(server, profile) {
    return sendMcp("hive.mcp-connect-cancel", server, profile);
}
/** 지금 상태를 묻는다 — 답은 `openMcpConnect`와 같은 글(`hive.mcp-connect-result`)로 온다. 취소 직전에 성공한 로그인은 connected다. */
export function queryMcpConnect(server, profile) {
    return sendMcp("hive.mcp-connect-status", server, profile);
}
function mcpConnectionRequest(server, action, profile) {
    const win = globalThis;
    const parent = win.parent;
    const origin = win.location?.origin;
    if (!parent || !origin || parent === win.self) {
        return Promise.reject(new Error("하이브 화면 안(iframe)에서만 연결을 다룰 수 있다"));
    }
    return new Promise((resolve, reject) => {
        const onMessage = (e) => {
            if (e.origin !== origin || e.source !== parent)
                return;
            const m = e.data;
            if (!m || m.type !== "hive.mcp-connection-result" || m.server !== server || m.action !== action)
                return;
            win.removeEventListener("message", onMessage);
            if (m.error || !m.status)
                reject(new Error(m.error || "연결 상태를 알 수 없다"));
            else
                resolve({ server, status: m.status, ...(m.profile ? { profile: m.profile } : {}), ...(m.account ? { account: m.account } : {}), ...(m.auth ? { auth: m.auth } : {}), ...(m.accounts ? { accounts: m.accounts } : {}) });
        };
        win.addEventListener("message", onMessage);
        parent.postMessage({ type: "hive.mcp-connection", server, action, profile }, origin);
    });
}
/** 지금 연결 상태. */
export function mcpConnection(server) {
    return mcpConnectionRequest(server, "status");
}
/** 있는 연결(`hive.mcp.profiles`)로 계정을 바꾼다 — 끊었던 것도 다시 잇는다. 비우면 기본 연결. 새 계정은 `openMcpConnect`. */
export function useMcpProfile(server, profile) {
    return mcpConnectionRequest(server, "use", profile);
}
/** 이 앱만 그 MCP를 못 쓰게 한다 — `profile`을 주면 그 계정 하나만 뺀다. 프로필·토큰은 남는다. */
export function disconnectMcp(server, profile) {
    return mcpConnectionRequest(server, "disconnect", profile);
}
/**
 * 앱 화면이 하이브 대화 패널(앱 화면 옆 패널)에 「지금 맥락」을 알린다 — 화면이 바뀔 때마다(고른 것·열린 것이 달라질 때) 부르면 된다.
 * 하이브는 마지막 값만 쥐고, 사람이 그 패널에서 세션에 말을 보낼 때 「앱: <앱 id>(<이름>) · <text>」 줄을 말 앞에 붙인다(바뀐 것만).
 * 세션은 그 줄로 지금 화면을 알고 앱을 직접 부린다(`hivectl app call`). `text`가 빈 글이면 맥락을 비운다. 글은 500자, `items`는 20개·항목당 200자에서 잘린다.
 * 하이브 안 iframe이 아니면(새 탭으로 연 화면) 아무 일도 하지 않고 `false`를 돌려준다.
 */
export function sendChatContext(text, items) {
    const win = globalThis;
    const parent = win.parent;
    const origin = win.location?.origin;
    if (!parent || !origin || parent === win.self)
        return false;
    parent.postMessage({ type: "hive.chat-context", text, ...(items && items.length > 0 ? { items } : {}) }, origin);
    return true;
}
