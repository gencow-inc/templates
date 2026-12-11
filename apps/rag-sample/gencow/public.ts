/**
 * gencow/public.ts — 랜딩(`/`)이 쓰는 경로 `/api/public/*`. 모두 POST이고 로그인 없이 부를 수 있다.
 *
 * 누가 묻는지는 서버가 정한다(`identify`):
 *  - 로그인 세션이 있으면 그 사용자다. 대화에 user.id를 남긴다.
 *  - 없으면 게스트다. 설정의 게스트 검색이 켜져 있어야 하고, `session`이 준 서명 토큰으로 같은 사람을 알아본다.
 * 본문의 사용자 번호, 모델, 지시문, 모르는 필드는 읽지 않는다. 데이터는 lib/data/public.ts만 지난다.
 * 앞의 관문에서 실패하면 뒤를 하지 않는다. AI를 부르는 것은 마지막이다. 실패 문구에 내부 원인을 담지 않는다.
 * 모든 경로가 속도 제한을 지난다: 아래 PUBLIC_ROUTES의 칸이 그 목록이다(test/public.test.ts).
 */
import { httpRoute } from "./runtime";
import * as C from "./constants";
import { publicMessage, runAnswer, runContinue, type AnswerInput } from "./lib/answer/pipeline";
import { sseAnswer, sseErrorResponse, type SseError } from "./lib/answer/sse";
import { getAi } from "./lib/ai";
import { DEFAULT_LIMIT_MESSAGE, DEFAULT_RATE_MESSAGE } from "./lib/config";
import * as data from "./lib/data/public";
import type { Owner } from "./lib/data/types";
import { AppError, ERROR_COPY, HTTP_STATUS, invalid, logError, notFound, type ErrorCode } from "./lib/errors";
import { appSecret, clientIp, hashIp, rateKey } from "./lib/token";
import { PROTOCOL_V, type Home } from "./shared/protocol";
import type { Ctx } from "./lib/types";

/** 경로 → 속도 제한 칸. 경로를 더하면 여기에 칸을 정해야 등록된다. `chat`의 값은 에이전트의 가드레일이 정한다 */
export const PUBLIC_ROUTES = {
  "home": "view", "session": "session", "chat": "chat", "history": "history", "conversation/end": "history", "feedback": "feedback", "evidence": "history", "file": "file",
} as const;
export type PublicPath = keyof typeof PUBLIC_ROUTES;
type Bucket = (typeof PUBLIC_ROUTES)[PublicPath];
const RATES: Record<Exclude<Bucket, "chat">, { max: number; windowSec: number }> = { view: C.VIEW_RATE, session: C.SESSION_RATE, history: C.HISTORY_RATE, feedback: C.FEEDBACK_RATE, file: C.FILE_RATE };

type Request = { headers: any; text(): Promise<string>; signal?: AbortSignal };
const header = (request: Request, name: string): string | null => {
  const h: any = request.headers;
  return (typeof h?.get === "function" ? h.get(name) : h?.[name]) ?? null;
};
const ipOf = (request: Request) => clientIp({ get: (n) => header(request, n) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const ok = (body: Record<string, unknown>) => json({ ok: true, v: PROTOCOL_V, ...body });

/** 화면에 보일 코드와 문구. 크레딧 부족과 한도는 구분하지 않는다 */
function publicError(e: unknown, agent?: data.LiveAgent): SseError {
  if (!(e instanceof AppError)) logError("public", e);
  let code: ErrorCode = e instanceof AppError ? e.code : "INTERNAL";
  if (code === "AI_CREDIT_EXHAUSTED" || code === "LIMIT_NOT_SET") code = "LIMIT_REACHED";
  if (code === "AI_UNAVAILABLE") code = "GENERATION_FAILED";
  let message = ERROR_COPY[code].what;
  if (code === "LIMIT_REACHED") message = agent?.guardrails.limitMessage || DEFAULT_LIMIT_MESSAGE;
  if (code === "RATE_LIMITED") message = agent?.guardrails.rateMessage || DEFAULT_RATE_MESSAGE;
  if (code === "GENERATION_FAILED") message = "답을 만들지 못했습니다. 다시 시도해 주세요.";
  const retryAfterSec = e instanceof AppError && typeof e.details?.retryAfterSec === "number" ? e.details.retryAfterSec : undefined;
  return { status: HTTP_STATUS[code] ?? 400, payload: { code, message, ...(retryAfterSec ? { retryAfterSec } : {}) } };
}

// ── 본문 ───────────────────────────────────────────
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(header(request, "content-length") ?? 0);
  if (declared > C.PUBLIC_BODY_MAX_BYTES) throw invalid("요청이 너무 큽니다.");
  let raw: string;
  try { raw = await request.text(); } catch { throw invalid("본문을 읽을 수 없습니다."); }
  if (new TextEncoder().encode(raw).length > C.PUBLIC_BODY_MAX_BYTES) throw invalid("요청이 너무 큽니다.");
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw invalid("본문이 올바르지 않습니다."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("본문이 올바르지 않습니다.");
  return body as Record<string, unknown>;
}
const str = (v: unknown, name: string, max: number): string => { if (typeof v !== "string" || !v || v.length > max) throw invalid(`${name}`); return v; };
const posInt = (v: unknown, name: string): number => { if (!Number.isInteger(v) || (v as number) <= 0 || (v as number) > 2_147_483_647) throw invalid(name); return v as number; };
const optInt = (v: unknown, name: string): number | null => (v === undefined || v === null ? null : posInt(v, name));

async function hit(ctx: Ctx, key: string, rate: { max: number; windowSec: number }) {
  const wait = await data.publicLimit(ctx, key, rate);
  if (wait !== null) throw new AppError("RATE_LIMITED", undefined, { retryAfterSec: wait });
}
/** 게스트 토큰의 서명과 IP 해시에 비밀값이 필요하다 */
function ensureOpen() { if (!appSecret()) throw new AppError("AGENT_UNAVAILABLE"); }

// ── 공통 관문 ───────────────────────────────────────
/** 로그인한 사용자 → 게스트 순서로 정한다 */
async function identify(ctx: Ctx, token: unknown, ip: string): Promise<Owner> {
  const me = await data.signedIn(ctx);
  if (me) {
    if (!me.active) throw new AppError("ACCOUNT_REMOVED");
    return { userId: me.userId, channel: "chat" };
  }
  if (!(await data.publicSettings(ctx)).guestEnabled) throw new AppError("GUEST_DISABLED");
  const visitorId = await data.verifyGuest(ctx, token);
  if (visitorId) return { visitorId };
  // 틀린 토큰도 IP 칸에서 센다
  await hit(ctx, await rateKey("bad_token", "app", ip), C.BAD_TOKEN_RATE);
  throw new AppError("TOKEN_INVALID");
}
type Gate = { agent: data.LiveAgent; owner: Owner; ip: string; ipHash: string };
/** 비밀값 → 사람 → 에이전트 → 차단 */
async function gate(ctx: Ctx, request: Request, body: Record<string, unknown>, seen: { agent?: data.LiveAgent }): Promise<Gate> {
  ensureOpen();
  const ip = ipOf(request), owner = await identify(ctx, body.token, ip);
  const agent = await data.liveAgent(ctx, str(body.agent, "agent", 80));
  if (!agent) throw new AppError("AGENT_UNAVAILABLE");
  seen.agent = agent;
  const ipHash = await hashIp(ip);
  if (await data.isBlocked(ctx, agent.id, owner, ipHash)) throw new AppError("BLOCKED");
  return { agent, owner, ip, ipHash };
}
/** 칸마다 IP와 사람을 따로 센다 */
async function limit(ctx: Ctx, bucket: Bucket, g: Gate, rate: { max: number; windowSec: number }) {
  const who = "visitorId" in g.owner ? `v:${g.owner.visitorId}` : `u:${g.owner.userId}`;
  await hit(ctx, await rateKey(bucket, g.agent.id, `ip:${g.ip}`), rate);
  await hit(ctx, await rateKey(bucket, g.agent.id, who), rate);
}
async function own(ctx: Ctx, g: Gate, id: unknown) {
  const c = await data.ownConversation(ctx, g.agent.id, g.owner, posInt(id, "conversationId"));
  if (!c) throw notFound();
  return c;
}

// ── 경로 ───────────────────────────────────────────
type Handler = (ctx: Ctx, request: Request, body: Record<string, unknown>, seen: { agent?: data.LiveAgent }) => Promise<Response>;
const HANDLERS: Record<Exclude<PublicPath, "chat" | "file">, Handler> = {
  /** 랜딩의 첫 읽기: 고를 챗봇, 게스트 검색이 켜졌는가, 지금 누구인가 */
  async home(ctx, request) {
    const ready = !!appSecret();
    if (ready) await hit(ctx, await rateKey("view", "app", ipOf(request)), C.VIEW_RATE);
    const [s, me, agents] = [await data.publicSettings(ctx), await data.signedIn(ctx), await data.liveAgents(ctx)];
    const home: Home = { orgName: s.orgName, guestEnabled: s.guestEnabled, user: me ? { name: me.name, email: me.email, isAdmin: me.isAdmin } : null, agents: ready ? agents : [] };
    return ok(home);
  },

  /** 게스트 토큰. 이전 토큰을 보내면 같은 게스트로 잇는다 */
  async session(ctx, request, body) {
    ensureOpen();
    await hit(ctx, await rateKey("session", "app", ipOf(request)), C.SESSION_RATE);
    if (!(await data.publicSettings(ctx)).guestEnabled) throw new AppError("GUEST_DISABLED");
    return ok({ token: await data.issueGuestToken(ctx, await data.verifyGuest(ctx, body.token, { resume: true })) });
  },

  /** 이 챗봇과 이어 가던 대화(새로 고침한 뒤). 없으면 빈 목록 */
  async history(ctx, request, body, seen) {
    const g = await gate(ctx, request, body, seen);
    await limit(ctx, "history", g, RATES.history);
    const id = await data.openConversationId(ctx, g.agent.id, g.owner);
    return ok({ conversationId: id, messages: id ? (await data.conversationMessages(ctx, g.agent.id, id)).map(publicMessage) : [] });
  },

  /** "새 대화": 지금 대화를 끝낸다. 관리자의 기록에는 남는다 */
  async "conversation/end"(ctx, request, body, seen) {
    const g = await gate(ctx, request, body, seen);
    await limit(ctx, "history", g, RATES.history);
    await data.endByOwner(ctx, g.agent.id, (await own(ctx, g, body.conversationId)).id);
    return ok({});
  },

  async feedback(ctx, request, body, seen) {
    const g = await gate(ctx, request, body, seen);
    await limit(ctx, "feedback", g, RATES.feedback);
    const value = body.value;
    if (value !== "up" && value !== "down" && value !== null) throw invalid("value");
    const seq = posInt(body.seq, "seq"), c = await own(ctx, g, body.conversationId);
    if (!(await data.rateMessage(ctx, g.agent.id, c.id, seq, value))) throw notFound();
    return ok({});
  },

  /** "근거 보기": 이 답이 인용한 조각의 글. 자기 대화의 답만 */
  async evidence(ctx, request, body, seen) {
    const g = await gate(ctx, request, body, seen);
    await limit(ctx, "history", g, RATES.history);
    const c = await own(ctx, g, body.conversationId);
    return ok({ items: await data.citedEvidence(ctx, g.agent.id, c.id, posInt(body.seq, "seq")) });
  },
};

/** 인용한 근거의 원본 파일 하나. 올린 파일만, 자기 대화의 답이 인용한 것만 내려 준다. 파일 이름은 헤더로만 보낸다 */
async function file(ctx: Ctx, request: Request): Promise<Response> {
  const seen: { agent?: data.LiveAgent } = {};
  try {
    const body = await readBody(request), g = await gate(ctx, request, body, seen);
    await limit(ctx, "file", g, RATES.file);
    const c = await own(ctx, g, body.conversationId);
    const hit = await data.citedFile(ctx, g.agent.id, c.id, posInt(body.seq, "seq"), posInt(body.no, "no"));
    if (!hit) throw notFound();
    const stored = await (ctx as any).storage.get(hit.storageKey).catch(() => null);
    if (!stored?.buffer) throw notFound();
    const name = hit.filename.replace(/[\\/\u0000-\u001f"]/g, "_");
    return new Response(stored.buffer, { status: 200, headers: {
      // 열어 보이지 않고 받게만 한다. 형식을 추측하지 못하게 막는다
      "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "no-store",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    } });
  } catch (e) { const x = publicError(e, seen.agent); return json({ ok: false, v: PROTOCOL_V, error: x.payload }, x.status); }
}

/** chat: 위 관문을 지난 뒤의 순서(다시 보낸 요청 → 속도 제한 → 진행 중 → 하루 한도 → 검색 → 생성)는 답변 모듈이 정한다 */
async function chat(ctx: Ctx, request: Request): Promise<Response> {
  const seen: { agent?: data.LiveAgent } = {};
  let input: Omit<AnswerInput, "hooks" | "signal">, rateLimit: () => Promise<void>, wantsStream: boolean, continueSeq: number | null = null;
  try {
    const body = await readBody(request);
    wantsStream = body.stream !== false;
    const g = await gate(ctx, request, body, seen), rails = g.agent.guardrails;
    const conversationId = optInt(body.conversationId, "conversationId") ?? undefined;
    // "이어서 보기": 끊긴 답의 순번. 대화 번호가 있어야 하고 질문 글은 받지 않는다
    continueSeq = optInt(body.continueSeq, "continueSeq");
    if (continueSeq && !conversationId) throw invalid("conversationId");
    const message = continueSeq ? "" : body.message;
    if (typeof message !== "string") throw invalid("message");
    input = {
      agentId: g.agent.id, config: g.agent.config, owner: g.owner, conversationId, turnKey: str(body.turnKey, "turnKey", C.TURN_KEY_MAX), message, ipHash: g.ipHash,
      limits: { app: (await data.publicSettings(ctx)).dailyAnswerLimit, agent: rails.dailyAnswerLimit, requireAgent: true }, maxMessageChars: rails.maxMessageChars,
      stores: data.publicStores(ctx), ai: getAi(ctx),
    };
    // 거절하면 수만 올리고 글은 저장하지 않는다
    rateLimit = async () => {
      try { await limit(ctx, "chat", g, { max: rails.ipLimit, windowSec: rails.ipWindowSec }); }
      catch (e) {
        if (e instanceof AppError && e.code === "RATE_LIMITED") await data.recordLimited(ctx, g.agent.id);
        throw e;
      }
    };
  } catch (e) { return sseErrorResponse(publicError(e, seen.agent)); }

  const mapError = (e: unknown) => publicError(e, seen.agent);
  const answer = (a: AnswerInput) => (continueSeq ? runContinue({ ...a, continueSeq }) : runAnswer(a));
  if (wantsStream) return sseAnswer(request, (hooks, signal) => answer({ ...input, signal, hooks: { ...hooks, rateLimit } }), mapError);
  try {
    const outcome = await answer({ ...input, signal: request.signal, hooks: { rateLimit } });
    if (outcome.kind === "stopped") throw new AppError("GENERATION_FAILED");
    return ok({ result: outcome.result });
  } catch (e) { return sseErrorResponse(mapError(e)); }
}

export async function handlePublic(ctx: Ctx, path: PublicPath, request: Request): Promise<Response> {
  if (path === "chat") return chat(ctx, request);
  if (path === "file") return file(ctx, request);
  const seen: { agent?: data.LiveAgent } = {};
  try { return await HANDLERS[path](ctx, request, await readBody(request), seen); }
  catch (e) { const x = publicError(e, seen.agent); return json({ ok: false, v: PROTOCOL_V, error: x.payload }, x.status); }
}

const route = (path: PublicPath) => httpRoute.post.path(`/api/public/${path}`).allowAnonymous()
  .handler(({ context, request }: { context: any; request: any }) => handlePublic(context, path, request));

export const publicRoutes = {
  publicHome: route("home"), publicSession: route("session"), publicChat: route("chat"), publicHistory: route("history"),
  publicConversationEnd: route("conversation/end"), publicFeedback: route("feedback"), publicEvidence: route("evidence"), publicFile: route("file"),
};
