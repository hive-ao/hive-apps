/**
 * 연결 상태. connected: 연결했다 · cancelled: 취소했다 · timeout: 시간 안에 로그인을 마치지 않았다 · preparing: 로그인이 아직
 * 열리지 않았다 · unreachable: 로그인 서비스에 닿지 않는다(다시 시도) · waiting: 브라우저 로그인을 기다린다 · none: 시작한
 * 로그인이 없다 · declined: 사람이 거절했다(다시 묻는 것은 하이브 화면의 단추) · failed: 실패.
 */
export type McpConnectStatus = "connected" | "cancelled" | "timeout" | "preparing" | "unreachable" | "waiting" | "none" | "declined";
/** 하이브가 앱 화면에 돌려주는 글. 키·토큰 값은 어디에도 없다. */
export interface McpConnectResult {
    type: "hive.mcp-connect-result";
    server: string;
    status: McpConnectStatus | "failed";
    profile?: string;
    error?: string;
    /** 아직 열리지 않은 서비스(preparing). */
    services?: string[];
    /** 로그인 창이 하이브가 도는 PC에 뜨는데 이 화면은 다른 기기다 — 그렇게 알린다. */
    on_hive_pc?: boolean;
}
export interface McpConnectOptions {
    /** 연결 이름 — 비우면 기본 연결, 새 이름이면 새 계정. */
    profile?: string;
    /** 로그인이 받을 서비스(「gmail」·「gmail:modify」, 수준이 없으면 읽기). */
    services?: string[];
    /** 쓰는 계정에 더한다 — 없으면 그 계정으로 바꾼다. `profile`을 비우면 하이브가 새 연결 이름을 짓고 결과의 `profile`에 준다. */
    add?: boolean;
    /** 「기다리는 중」을 포함해 오는 글마다 부른다 — 대화 안 카드를 그릴 때. */
    onStatus?: (result: McpConnectResult) => void;
}
/**
 * 앱 화면이 하이브에 이 MCP의 연결을 청한다. 로그인 방식이 있는 MCP는 하이브가 창을 그리지 않고 로그인만 시작하며
 * (`onStatus`로 waiting이 온다), 없는 MCP는 하이브 셸이 키 폼을 연다. 값은 앱을 거치지 않는다. 서버 이름은 설명 파일
 * `mcp`에 적은 것과 `mcp.services`의 것(처음이면 하이브가 사람에게 먼저 묻는다)만 된다. 끝나면 결과로 풀리고, 실패는 거절된다. 하이브 안 iframe(`/apps/<id>/`)에서만 된다.
 */
export declare function openMcpConnect(server: string, options?: McpConnectOptions): Promise<Exclude<McpConnectStatus, "waiting">>;
/** 기다리는 로그인의 창을 다시 연다 — 같은 로그인이 이어진다. */
export declare function reopenMcpConnect(server: string, profile?: string): boolean;
/** 기다리는 로그인을 취소한다 — `openMcpConnect`는 cancelled로 풀린다. */
export declare function cancelMcpConnect(server: string, profile?: string): boolean;
/** 지금 상태를 묻는다 — 답은 `openMcpConnect`와 같은 글(`hive.mcp-connect-result`)로 온다. 취소 직전에 성공한 로그인은 connected다. */
export declare function queryMcpConnect(server: string, profile?: string): boolean;
/** 앱의 MCP 연결 상태 — 하이브가 `hive.mcp-connection-result`로 돌려준다. */
export interface McpConnectionState {
    server: string;
    status: "connected" | "none" | "expired" | "disconnected";
    /** 연결 방식 — expired면 "login"은 다시 로그인, "token"은 토큰을 다시 넣는다. */
    auth?: "login" | "token";
    profile?: string;
    account?: string;
    /** 앱이 쓰는 계정 전부(위 칸들은 고른 계정의 것). 연결을 하나만 두는 MCP·끊은 앱·옛 하이브에는 없다. */
    accounts?: McpAccount[];
}
/** 앱이 쓰는 계정 하나. */
export interface McpAccount {
    profile: string;
    account?: string;
    status: "connected" | "none" | "expired" | "disconnected";
    auth?: "login" | "token";
}
/** 지금 연결 상태. */
export declare function mcpConnection(server: string): Promise<McpConnectionState>;
/** 있는 연결(`hive.mcp.profiles`)로 계정을 바꾼다 — 끊었던 것도 다시 잇는다. 비우면 기본 연결. 새 계정은 `openMcpConnect`. */
export declare function useMcpProfile(server: string, profile?: string): Promise<McpConnectionState>;
/** 이 앱만 그 MCP를 못 쓰게 한다 — `profile`을 주면 그 계정 하나만 뺀다. 프로필·토큰은 남는다. */
export declare function disconnectMcp(server: string, profile?: string): Promise<McpConnectionState>;
/**
 * 앱 화면이 하이브 대화 패널(앱 화면 옆 패널)에 「지금 맥락」을 알린다 — 화면이 바뀔 때마다(고른 것·열린 것이 달라질 때) 부르면 된다.
 * 하이브는 마지막 값만 쥐고, 사람이 그 패널에서 세션에 말을 보낼 때 「앱: <앱 id>(<이름>) · <text>」 줄을 말 앞에 붙인다(바뀐 것만).
 * 세션은 그 줄로 지금 화면을 알고 앱을 직접 부린다(`hivectl app call`). `text`가 빈 글이면 맥락을 비운다. 글은 500자, `items`는 20개·항목당 200자에서 잘린다.
 * 하이브 안 iframe이 아니면(새 탭으로 연 화면) 아무 일도 하지 않고 `false`를 돌려준다.
 */
export declare function sendChatContext(text: string, items?: string[]): boolean;
