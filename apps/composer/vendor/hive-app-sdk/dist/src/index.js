// 하이브 앱 SDK — 설계 docs/design-apps.md §5~§7.
//   defineApp({id, actions}) : 앱을 stdio MCP 서버로 연다(하이브 → 앱 동작, §7.1)
//   hive.notify(...)         : 앱 API로 알림을 보낸다(앱 → 하이브, §7.2)
//   hive.ask(...)            : 하이브 질문 응답 풀(도구 꺼짐)에 묻고 답 글을 바로 받는다(§7.2)
//   hive.mcp.tools·call·result: 설명 파일 `mcp`에 적은 MCP를 하이브를 거쳐 부른다(§7.2)
//   longJob / jobStatusAction: 60초 넘을 수 있는 일의 꼴(§7.1 「긴 일 꼴」)
import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
function apiEnv(what) {
    const api = process.env.HIVE_APP_API;
    const token = process.env.HIVE_APP_TOKEN;
    if (!api || !token)
        throw new Error(`HIVE_APP_API·HIVE_APP_TOKEN이 없다 — 하이브가 띄운 앱만 ${what}할 수 있다`);
    return { api: api.replace(/\/+$/, ""), token };
}
async function apiPost(method, body) {
    const { api, token } = apiEnv(method);
    const res = await fetch(`${api}/v1/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
    });
    if (!res.ok)
        throw new Error(`${method} 실패: HTTP ${res.status} ${(await res.text()).trim()}`.trim());
    return (await res.json());
}
/** 앱 API 호출 — 환경(HIVE_APP_API·HIVE_APP_TOKEN)은 부를 때 읽는다. */
export const hive = {
    async notify(n) {
        await apiPost("notify", { title: n.title, body: n.body ?? "", level: n.level ?? "info" });
    },
    /**
     * 하이브 질문 응답 풀에 묻는다(권한 `ask`). 도구가 꺼진 풀이라 받은 글 속 지시가 AI를 움직여도 할 수 있는 일이 없다.
     * 앱마다 동시에 1건 — 답 전에 또 부르면 429. 바깥에 남는 일은 `mcp.call` 쓰기 관문으로만 한다.
     */
    ask(a) {
        return apiPost("ask", { prompt: a.prompt, system: a.system, model: a.model, timeout: a.timeout });
    },
    /**
     * 하이브에게 웹 조회를 맡긴다(권한 `web.lookup`). 답은 기다리지 않는다 — id를 받고, 끝나면 하이브가 앱 전용 세션에 결과를 넣는다.
     * `turn`은 동작이 받은 `ctx.turn`이다(없으면 403). 앱마다 동시 1건·분당 5건(429), 물음은 500자까지이고 이메일·휴대전화 번호가 있으면 400.
     * 이 메서드가 없는 하이브는 404다.
     */
    web: {
        lookup(q) {
            return apiPost("web.lookup", { question: q.question, url: q.url, turn: q.turn });
        },
        /** 제 앱의 조회만 읽는다(남의 것·7일 지난 것은 404). */
        get(id) {
            return apiPost("web.lookup.get", { id });
        },
    },
    /**
     * 바깥 서비스는 앱이 직접 부르지 않고 설명 파일 `mcp`에 적어 하이브를 거쳐 부른다.
     * 설명 파일 permissions에 `mcp`가 있어야 하고, 서버 이름은 `mcp`에 적은 것만 된다(아니면 403).
     */
    mcp: {
        async tools(server) {
            return (await apiPost("mcp.tools", { server })).tools;
        },
        /**
         * 사람이 이 앱에 연결할 수 있는 서비스 목록 — 설명 파일 `mcp`에 없어도 된다. 연결은 화면의 `openMcpConnect`로 청하고,
         * 처음이면 하이브가 사람에게 먼저 묻는다.
         */
        async services() {
            return (await apiPost("mcp.services", {})).services ?? [];
        },
        /** 읽기 도구만 부른다 — 읽기(readOnly)가 아니면 서버를 부르지 않고 403. 쓰기는 `call`이다. */
        async read(server, tool, args = {}) {
            return (await apiPost("mcp.read", { server, tool, args })).text;
        },
        call(server, tool, args = {}, opts = {}) {
            return apiPost("mcp.call", { server, tool, args, press: opts.press });
        },
        /**
         * 이 앱이 쓰는 이 MCP의 계정(연결) 이름들(사람이 이 앱에 더한 것만 — 그 밖의 이름을 적은 호출은 403) — 한 서비스에 계정이 여럿이면(예: 구글 계정 둘) 도구마다 `profile` 인자에 넣어 계정마다 부른다.
         * 연결을 여럿 두지 않는 MCP는 빈 목록이다 — `profile` 없이 부른다. 이름과 기본 표시만 오고 값은 오지 않는다.
         */
        async profiles(server) {
            return (await apiPost("mcp.profiles", { server })).profiles ?? [];
        },
        /**
         * 이 앱이 이 MCP에 어떻게 연결돼 있나. 하이브는 앱마다 고른 계정을 기억해, `profile` 없이 부른 호출에 넣는다.
         * 계정 바꾸기·끊기는 사람이 화면에서 한다(`ui`의 `useMcpProfile`·`disconnectMcp`). 끊은 MCP의 호출은 403이다.
         */
        status(server) {
            return apiPost("mcp.status", { server });
        },
        result(decisionId) {
            return apiPost("mcp.result", { decision_id: decisionId });
        },
    },
};
/** 앱 데이터 폴더 — 앱은 여기에만 쓴다. */
export function dataDir() {
    const d = process.env.HIVE_APP_DATA;
    if (!d)
        throw new Error("HIVE_APP_DATA가 없다");
    return d;
}
function toolList(def) {
    return Object.entries(def.actions).map(([name, a]) => ({
        name,
        description: a.description,
        inputSchema: a.inputSchema ?? { type: "object", properties: {} },
        annotations: a.write ? { readOnlyHint: false, destructiveHint: true } : { readOnlyHint: true },
    }));
}
/** tools/call 한 번을 처리한다(테스트가 서버 없이도 부른다). */
export async function callAction(def, name, args = {}, meta) {
    const a = def.actions[name];
    if (!a)
        return { isError: true, content: [{ type: "text", text: `알 수 없는 동작: ${name}` }] };
    try {
        const press = meta?.["hive/press"];
        const turn = meta?.["hive/turn"];
        const ctx = {};
        if (typeof press === "string")
            ctx.press = press;
        if (typeof turn === "string")
            ctx.turn = turn;
        const out = await a.handler(args, ctx);
        const text = typeof out === "string" ? out : JSON.stringify(out ?? null);
        return { content: [{ type: "text", text }] };
    }
    catch (e) {
        return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
    }
}
export function defineApp(def) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(def.id))
        throw new Error(`앱 id는 ^[a-z0-9][a-z0-9-]*$ 여야 한다: ${def.id}`);
    const server = new Server({ name: def.id, version: def.version ?? "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolList(def) }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => callAction(def, req.params.name, (req.params.arguments ?? {}), req.params._meta));
    return {
        def,
        server,
        /** 표준 입출력으로 MCP를 말한다 — 앱 main이 마지막에 부른다. */
        async start() {
            await server.connect(new StdioServerTransport());
        },
    };
}
const jobs = new Map();
/**
 * 긴 일을 시작하고 작업 id를 바로 돌려준다. 끝·실패는 notify(본문에 작업 id)로 알린다.
 * 동작 핸들러가 `return longJob(...)`으로 쓴다. 조회는 jobStatusAction().
 */
export function longJob(title, run) {
    const job = { job_id: randomUUID().slice(0, 8), title, state: "running", started_at: new Date().toISOString() };
    jobs.set(job.job_id, job);
    void (async () => {
        let level = "info";
        let body;
        try {
            job.result = await run();
            job.state = "done";
            body = `작업 ${job.job_id} 끝`;
        }
        catch (e) {
            job.state = "failed";
            job.error = e instanceof Error ? e.message : String(e);
            level = "error";
            body = `작업 ${job.job_id} 실패: ${job.error}`;
        }
        job.ended_at = new Date().toISOString();
        try {
            await hive.notify({ title, body, level });
        }
        catch {
            // 알림 실패가 작업 결과를 바꾸지 않는다 — job_status로 읽을 수 있다.
        }
    })();
    return { job_id: job.job_id };
}
/** `<id>.job_status {job_id}` 읽기 동작 틀 — actions에 넣는다. */
export function jobStatusAction() {
    return {
        description: "긴 일의 진행·결과 조회 (job_id)",
        inputSchema: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] },
        handler: (args) => {
            const j = jobs.get(String(args.job_id ?? ""));
            if (!j)
                throw new Error(`알 수 없는 작업: ${String(args.job_id ?? "")}`);
            return j;
        },
    };
}
