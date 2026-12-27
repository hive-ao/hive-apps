import { Server } from "@modelcontextprotocol/sdk/server/index.js";
/** 동작 입력 스키마(JSON Schema 객체). SDK는 검증하지 않는다 — 핸들러가 한다. */
export type InputSchema = {
    type: "object";
    properties?: Record<string, unknown>;
    required?: string[];
};
export interface Action {
    description: string;
    inputSchema?: InputSchema;
    /** true면 바깥에 남는 쓰기 동작 — MCP 주석으로 표시한다(설명 파일 actions_write에도 적는다). */
    write?: boolean;
    /** 문자열은 그대로, 그 밖은 JSON으로 답한다. 던지면 isError 답이 된다. */
    handler: (args: Record<string, unknown>, ctx: ActionContext) => unknown | Promise<unknown>;
}
/** 동작 한 번의 부가 정보. */
export interface ActionContext {
    /**
     * 사람이 카드 단추를 눌러 부른 쓰기 동작이면 하이브가 주는 한 번짜리 표. 그 안의 쓰기 `mcp.call`에 `{ press }`로 실으면
     * 「한다」 결정 없이 바로 실행된다 — 쓰기 하나에만, 동작이 끝나기 전까지만. 저장·로그에 남기지 않는다.
     */
    press?: string;
    /**
     * 앱 전용 세션이 사람 글로 시작한 차례에 부른 동작이면 하이브가 주는 한 번짜리 표. `hive.web.lookup`에 싣는다 — 한 번만,
     * 동작이 끝나기 전까지만. 저장·로그에 남기지 않는다.
     */
    turn?: string;
}
export interface AppDef {
    id: string;
    version?: string;
    actions: Record<string, Action>;
}
export interface NotifyInput {
    title: string;
    body?: string;
    level?: "info" | "warn" | "error";
}
/** MCP의 계정(연결) 하나(`mcp.profiles`) — 이름은 그 MCP 도구의 `profile` 입력에 넣는 값이다. 값(키·토큰)은 오지 않는다. */
export interface McpProfile {
    name: string;
    /** 도구를 `profile` 없이 부르면 쓰이는 계정. */
    default?: boolean;
}
/** 앱의 MCP 연결 상태(`mcp.status`). expired는 로그인 풀림, disconnected는 사람이 이 앱에서 끊음. 값(키·토큰)은 오지 않는다. */
export interface McpStatus {
    server: string;
    status: "connected" | "none" | "expired" | "disconnected";
    /** 연결 방식 — expired면 "login"은 다시 로그인, "token"은 토큰을 다시 넣는다. */
    auth?: "login" | "token";
    /** 쓰는 연결 이름. */
    profile?: string;
    /** MCP의 확인이 알려 주는 계정 표시. */
    account?: string;
    /** 이 앱이 쓰는 계정 전부(위 칸들은 고른 계정의 것). 연결을 하나만 두는 MCP·끊은 앱·옛 하이브에는 없다. */
    accounts?: {
        profile: string;
        account?: string;
        status: "connected" | "none" | "expired" | "disconnected";
        auth?: "login" | "token";
    }[];
}
/** 사람이 연결할 수 있는 서비스 하나(`mcp.services`). 주소·토큰은 오지 않는다. declined는 사람이 거절해 둔 것. */
export interface McpService {
    name: string;
    title: string;
    description: string;
    status: "connected" | "none" | "expired" | "disconnected" | "declined";
    /** 연결 방식 — expired면 "login"은 다시 로그인, "token"은 토큰을 다시 넣는다. */
    auth?: "login" | "token";
    profile?: string;
}
/** 하이브를 거쳐 부르는 MCP 도구 하나(`mcp.tools`). readOnly가 아니면 쓰기라 사람 관문이 있다. */
export interface McpTool {
    name: string;
    description?: string;
    input_schema?: unknown;
    read_only: boolean;
}
/** `mcp.call`의 답 — 읽기는 text, 쓰기는 pending과 decision_id(사람이 「한다」고 하면 실행된다). */
export interface McpCallResult {
    ok: boolean;
    text?: string;
    pending?: boolean;
    decision_id?: string;
    message?: string;
}
/** 보류된 쓰기 호출의 결과(`mcp.result`). status: pending·done·refused·failed·unknown. */
export interface McpResult {
    decision_id: string;
    status: "pending" | "done" | "refused" | "failed" | "unknown";
    text?: string;
    is_error?: boolean;
}
/** `ask` 입력 — prompt에 받은 글(메일·메신저)은 자료로만 넣는다. */
export interface AskInput {
    prompt: string;
    system?: string;
    /**
     * 비우면 하이브가 정한다 — 전역 ask 풀이 하나면 그 풀의 모델. 풀이 없으면 오류 코드 `ask_no_pool`,
     * 둘 이상이면 `ask_model_required`(응답 본문 `{ok:false, code, error, models}`의 models가 고를 수 있는 모델),
     * 풀 없는 모델을 넘기면 `ask_model_not_allowed`. 모두 HTTP 409.
     */
    model?: string;
    /** 초. 비우면 하이브 기본. */
    timeout?: number;
}
/** `ask`의 답 — 하이브 질문 응답 풀이 돌려준 글과 토큰 수. */
export interface AskResult {
    answer: string;
    model: string;
    usage: {
        input: number;
        output: number;
        cache_read: number;
        cache_creation: number;
    };
}
/** `web.lookup.get`의 답. sources는 조사가 실제로 연 주소만이다. checked_at·error는 안 끝났거나 없으면 빈 글. */
export interface WebLookup {
    state: "running" | "done" | "failed";
    question: string;
    answer: string;
    sources: string[];
    checked_at: string;
    error: string;
}
/** 앱 API 호출 — 환경(HIVE_APP_API·HIVE_APP_TOKEN)은 부를 때 읽는다. */
export declare const hive: {
    notify(n: NotifyInput): Promise<void>;
    /**
     * 하이브 질문 응답 풀에 묻는다(권한 `ask`). 도구가 꺼진 풀이라 받은 글 속 지시가 AI를 움직여도 할 수 있는 일이 없다.
     * 앱마다 동시에 1건 — 답 전에 또 부르면 429. 바깥에 남는 일은 `mcp.call` 쓰기 관문으로만 한다.
     */
    ask(a: AskInput): Promise<AskResult>;
    /**
     * 하이브에게 웹 조회를 맡긴다(권한 `web.lookup`). 답은 기다리지 않는다 — id를 받고, 끝나면 하이브가 앱 전용 세션에 결과를 넣는다.
     * `turn`은 동작이 받은 `ctx.turn`이다(없으면 403). 앱마다 동시 1건·분당 5건(429), 물음은 500자까지이고 이메일·휴대전화 번호가 있으면 400.
     * 이 메서드가 없는 하이브는 404다.
     */
    web: {
        lookup(q: {
            question: string;
            url?: string;
            turn?: string;
        }): Promise<{
            id: string;
        }>;
        /** 제 앱의 조회만 읽는다(남의 것·7일 지난 것은 404). */
        get(id: string): Promise<WebLookup>;
    };
    /**
     * 바깥 서비스는 앱이 직접 부르지 않고 설명 파일 `mcp`에 적어 하이브를 거쳐 부른다.
     * 설명 파일 permissions에 `mcp`가 있어야 하고, 서버 이름은 `mcp`에 적은 것만 된다(아니면 403).
     */
    mcp: {
        tools(server: string): Promise<McpTool[]>;
        /**
         * 사람이 이 앱에 연결할 수 있는 서비스 목록 — 설명 파일 `mcp`에 없어도 된다. 연결은 화면의 `openMcpConnect`로 청하고,
         * 처음이면 하이브가 사람에게 먼저 묻는다.
         */
        services(): Promise<McpService[]>;
        /** 읽기 도구만 부른다 — 읽기(readOnly)가 아니면 서버를 부르지 않고 403. 쓰기는 `call`이다. */
        read(server: string, tool: string, args?: Record<string, unknown>): Promise<string>;
        call(server: string, tool: string, args?: Record<string, unknown>, opts?: {
            press?: string;
        }): Promise<McpCallResult>;
        /**
         * 이 앱이 쓰는 이 MCP의 계정(연결) 이름들(사람이 이 앱에 더한 것만 — 그 밖의 이름을 적은 호출은 403) — 한 서비스에 계정이 여럿이면(예: 구글 계정 둘) 도구마다 `profile` 인자에 넣어 계정마다 부른다.
         * 연결을 여럿 두지 않는 MCP는 빈 목록이다 — `profile` 없이 부른다. 이름과 기본 표시만 오고 값은 오지 않는다.
         */
        profiles(server: string): Promise<McpProfile[]>;
        /**
         * 이 앱이 이 MCP에 어떻게 연결돼 있나. 하이브는 앱마다 고른 계정을 기억해, `profile` 없이 부른 호출에 넣는다.
         * 계정 바꾸기·끊기는 사람이 화면에서 한다(`ui`의 `useMcpProfile`·`disconnectMcp`). 끊은 MCP의 호출은 403이다.
         */
        status(server: string): Promise<McpStatus>;
        result(decisionId: string): Promise<McpResult>;
    };
};
/** 앱 데이터 폴더 — 앱은 여기에만 쓴다. */
export declare function dataDir(): string;
/** tools/call 한 번을 처리한다(테스트가 서버 없이도 부른다). */
export declare function callAction(def: AppDef, name: string, args?: Record<string, unknown>, meta?: Record<string, unknown>): Promise<{
    isError: boolean;
    content: {
        type: "text";
        text: string;
    }[];
} | {
    content: {
        type: "text";
        text: string;
    }[];
    isError?: undefined;
}>;
export declare function defineApp(def: AppDef): {
    def: AppDef;
    server: Server<{
        method: string;
        params?: {
            [x: string]: unknown;
            _meta?: {
                [x: string]: unknown;
                progressToken?: string | number | undefined;
                "io.modelcontextprotocol/related-task"?: {
                    taskId: string;
                } | undefined;
            } | undefined;
        } | undefined;
    }, {
        method: string;
        params?: {
            [x: string]: unknown;
            _meta?: {
                [x: string]: unknown;
                progressToken?: string | number | undefined;
                "io.modelcontextprotocol/related-task"?: {
                    taskId: string;
                } | undefined;
            } | undefined;
        } | undefined;
    }, {
        [x: string]: unknown;
        _meta?: {
            [x: string]: unknown;
            progressToken?: string | number | undefined;
            "io.modelcontextprotocol/related-task"?: {
                taskId: string;
            } | undefined;
        } | undefined;
    }>;
    /** 표준 입출력으로 MCP를 말한다 — 앱 main이 마지막에 부른다. */
    start(): Promise<void>;
};
export interface Job {
    job_id: string;
    title: string;
    state: "running" | "done" | "failed";
    result?: unknown;
    error?: string;
    started_at: string;
    ended_at?: string;
}
/**
 * 긴 일을 시작하고 작업 id를 바로 돌려준다. 끝·실패는 notify(본문에 작업 id)로 알린다.
 * 동작 핸들러가 `return longJob(...)`으로 쓴다. 조회는 jobStatusAction().
 */
export declare function longJob(title: string, run: () => Promise<unknown>): {
    job_id: string;
};
/** `<id>.job_status {job_id}` 읽기 동작 틀 — actions에 넣는다. */
export declare function jobStatusAction(): Action;
