/**
 * gencow/lib/data/public.ts — 랜딩의 접근 모듈. 부르는 곳은 `/api/public/*`뿐이다.
 * 게스트는 세션이 없고 일반 사용자는 관리자가 아니라 `ctx.db`가 0건이다. 그래서 여기서만 `ctx.unsafeDb`를 쓴다.
 * 행 단위 정책이 지켜 주지 않으므로 모든 함수가 확인한 agentId와 대화의 주인(게스트 또는 사용자)을 조건에 건다.
 * DB 객체를 밖으로 내보내지 않는다.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { agentGuardrails, agents, blocks, chunks, conversations, documents, messages, settings, sources, visitors } from "../../schema";
import { user } from "../../schema-auth";
import { HISTORY_PAGE, IDLE_END_MS, VISITOR_RESUME_MS, VISITOR_TOKEN_TTL_MS } from "../../constants";
import { readConfig, type AgentConfig } from "../config";
import { conversationStore, endConversation, findConversation, ownerCond, setFeedback } from "../conversations";
import { quotaStore } from "../quota";
import { overLimit } from "../ratelimit";
import { isActive, isAdmin } from "../roles";
import { searchStore } from "../search";
import { readToken, signToken } from "../token";
import type { HomeAgent, PublicEvidence } from "../../shared/protocol";
import type { Ctx } from "../types";
import { asVerified, type AnswerStores, type ConversationRow, type MessageRow, type Owner, type VerifiedAgentId } from "./types";

function publicDb(ctx: Ctx): any {
  // gencow-allow-unsafe-db reason: 게스트는 로그인 세션이 없고 일반 사용자는 관리자가 아니라 행 단위 정책 때문에 ctx.db가 0건이다 scope: 공개 ID로 확인한 게시 에이전트와, 서명한 게스트 토큰이나 세션의 사용자가 주인인 대화만 owner: rag-sample test: test/boundary.test.ts, test/public.test.ts
  const db = (ctx as any).unsafeDb;
  if (!db) throw new Error("public_db_unavailable");
  return db;
}

// ── 앱 설정 ───────────────────────────────────────
export async function publicSettings(ctx: Ctx): Promise<{ orgName: string; guestEnabled: boolean; dailyAnswerLimit: number | null }> {
  const [s] = await publicDb(ctx).select({ orgName: settings.orgName, guestEnabled: settings.guestEnabled, dailyAnswerLimit: settings.dailyAnswerLimit }).from(settings).where(eq(settings.id, 1)).limit(1);
  return s ?? { orgName: "", guestEnabled: true, dailyAnswerLimit: null };
}

// ── 에이전트 ──────────────────────────────────────
export type LiveAgent = { id: VerifiedAgentId; config: AgentConfig; guardrails: typeof agentGuardrails.$inferSelect };
/** 게시했고 멈추거나 지우지 않은 것 */
const isLive = and(eq(agents.status, "live"), isNull(agents.deletedAt), isNotNull(agents.publishedConfig));

/** 랜딩에서 고르는 목록. 만든 순서 */
export async function liveAgents(ctx: Ctx): Promise<HomeAgent[]> {
  return publicDb(ctx).select({ id: agents.publicId, name: agents.name, maxMessageChars: agentGuardrails.maxMessageChars })
    .from(agents).innerJoin(agentGuardrails, eq(agentGuardrails.agentId, agents.id)).where(isLive).orderBy(asc(agents.id));
}
const PUBLIC_ID = /^a_[A-Za-z0-9_-]{8,64}$/;
/** 공개 ID → 에이전트. 랜딩에는 게시한 설정만 적용한다 */
export async function liveAgent(ctx: Ctx, publicId: string): Promise<LiveAgent | null> {
  if (!PUBLIC_ID.test(publicId)) return null;
  const [r] = await publicDb(ctx).select({ id: agents.id, config: agents.publishedConfig, g: agentGuardrails })
    .from(agents).innerJoin(agentGuardrails, eq(agentGuardrails.agentId, agents.id)).where(and(eq(agents.publicId, publicId), isLive)).limit(1);
  return r ? { id: asVerified(r.id), config: readConfig(r.config), guardrails: r.g } : null;
}

// ── 사람 ─────────────────────────────────────────
export type SignedIn = { userId: string; name: string; email: string; active: boolean; isAdmin: boolean };
/** 세션의 사용자. 역할과 상태는 요청마다 DB에서 읽는다 */
export async function signedIn(ctx: Ctx): Promise<SignedIn | null> {
  const me = ctx.auth?.getUserIdentity?.();
  if (!me?.id) return null;
  const [u] = await publicDb(ctx).select({ name: user.name, email: user.email, role: (user as any).role, status: (user as any).status }).from(user).where(eq(user.id, me.id)).limit(1);
  return u ? { userId: me.id, name: u.name ?? "", email: u.email ?? "", active: isActive(u), isAdmin: isAdmin(u) } : null;
}

/** 게스트 토큰의 방문자 번호. `resume`이면 만료 뒤 VISITOR_RESUME_MS까지 같은 사람으로 본다 */
export async function verifyGuest(ctx: Ctx, token: unknown, o: { resume?: boolean } = {}, now = Date.now()): Promise<number | null> {
  const t = await readToken(token);
  if (!t || t.exp + (o.resume ? VISITOR_RESUME_MS : 0) <= now) return null;
  const [v] = await publicDb(ctx).select({ id: visitors.id }).from(visitors).where(and(eq(visitors.id, t.vid), eq(visitors.tokenVersion, t.tv))).limit(1);
  return v?.id ?? null;
}
export async function issueGuestToken(ctx: Ctx, visitorId: number | null, now = Date.now()) {
  const db = publicDb(ctx), seen = new Date(now);
  const [row] = visitorId
    ? await db.update(visitors).set({ lastSeenAt: seen }).where(eq(visitors.id, visitorId)).returning()
    : await db.insert(visitors).values({ firstSeenAt: seen, lastSeenAt: seen }).returning();
  return signToken({ vid: row.id, tv: row.tokenVersion, exp: now + VISITOR_TOKEN_TTL_MS });
}

export async function isBlocked(ctx: Ctx, agentId: VerifiedAgentId, owner: Owner, ipHash: string): Promise<boolean> {
  const who = "visitorId" in owner ? { kind: "visitor", value: String(owner.visitorId) } : { kind: "user", value: owner.userId };
  const rows = await publicDb(ctx).select({ kind: blocks.kind, value: blocks.value }).from(blocks).where(and(eq(blocks.agentId, agentId), inArray(blocks.value, [ipHash, who.value])));
  return rows.some((b: any) => (b.kind === "ip" && b.value === ipHash) || (b.kind === who.kind && b.value === who.value));
}

// ── 한도 ─────────────────────────────────────────
/** 넘었으면 다시 보낼 때까지의 초 */
export const publicLimit = (ctx: Ctx, key: string, rate: { max: number; windowSec: number }) => overLimit(publicDb(ctx), key, rate);
export const recordLimited = (ctx: Ctx, agentId: VerifiedAgentId) => quotaStore(publicDb(ctx)).recordLimited(agentId);

/** 답변 모듈이 받는 저장소 */
export const publicStores = (ctx: Ctx): AnswerStores => {
  const db = publicDb(ctx);
  return { search: searchStore(db), conversations: conversationStore(db), quota: quotaStore(db) };
};

// ── 대화 ─────────────────────────────────────────
const isIdle = (c: { state: string; lastMessageAt: Date }, now: number) => c.state === "ongoing" && now - c.lastMessageAt.getTime() >= IDLE_END_MS;
/** 이 사람의 대화. 오래 쉬었으면 읽는 김에 끝낸다 */
export async function ownConversation(ctx: Ctx, agentId: VerifiedAgentId, owner: Owner, conversationId: number, now = Date.now()): Promise<ConversationRow | null> {
  const db = publicDb(ctx), c = await findConversation(db, agentId, owner, conversationId);
  if (c && isIdle(c, now)) { await endConversation(db, agentId, c.id, "idle"); return { ...c, state: "ended" }; }
  return c;
}
/** 이 사람이 이 에이전트와 이어 가던 대화 번호 */
export async function openConversationId(ctx: Ctx, agentId: VerifiedAgentId, owner: Owner, now = Date.now()): Promise<number | null> {
  const [c] = await publicDb(ctx).select().from(conversations).where(and(eq(conversations.agentId, agentId), eq(conversations.state, "ongoing"), ownerCond(owner))).orderBy(desc(conversations.lastMessageAt), desc(conversations.id)).limit(1);
  return c && !isIdle(c, now) ? c.id : null;
}
/** 최근 글을 오래된 것부터. 실패했거나 멈춘 답(빈 글)은 뺀다 */
export async function conversationMessages(ctx: Ctx, agentId: VerifiedAgentId, conversationId: number): Promise<MessageRow[]> {
  const rows: MessageRow[] = await publicDb(ctx).select().from(messages).where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId))).orderBy(desc(messages.seq)).limit(HISTORY_PAGE);
  return rows.reverse().filter((m) => m.role === "visitor" || (m.state !== "error" && !!m.content));
}
export const endByOwner = (ctx: Ctx, agentId: VerifiedAgentId, conversationId: number) => endConversation(publicDb(ctx), agentId, conversationId, "visitor");
export const rateMessage = (ctx: Ctx, agentId: VerifiedAgentId, conversationId: number, seq: number, value: "up" | "down" | null) => setFeedback(publicDb(ctx), agentId, conversationId, seq, value);

// ── 근거와 원본 파일 ───────────────────────────────
/** 방문자에게 보이는 답의 근거 목록: 답에 인용한 것만. publicMessage의 출처와 같은 조건이다 */
async function citedRefs(ctx: Ctx, agentId: VerifiedAgentId, conversationId: number, seq: number) {
  const [m] = await publicDb(ctx).select({ state: messages.state, noCitation: messages.noCitation, evidence: messages.evidence }).from(messages)
    .where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), eq(messages.seq, seq), eq(messages.role, "assistant"))).limit(1);
  if (!m || m.state !== "answered" || m.noCitation) return [];
  return (m.evidence ?? []).filter((r: { cited: boolean }) => r.cited).sort((a: { no: number }, b: { no: number }) => a.no - b.no);
}
/** 이 대화의 이 답이 인용한 조각의 글. 점수와 안 쓴 조각은 주지 않는다. 대화의 주인은 부르는 쪽이 이미 확인했다 */
export async function citedEvidence(ctx: Ctx, agentId: VerifiedAgentId, conversationId: number, seq: number): Promise<PublicEvidence[]> {
  const refs = await citedRefs(ctx, agentId, conversationId, seq);
  if (!refs.length) return [];
  const rows: { chunkId: number; documentId: number; section: { path: string[] }; text: string; hasFile: string | null }[] = await publicDb(ctx)
    .select({ chunkId: chunks.id, documentId: chunks.documentId, section: chunks.sectionRef, text: chunks.text, hasFile: documents.storageKey })
    .from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId))
    .where(and(eq(chunks.agentId, agentId), eq(documents.agentId, agentId), inArray(chunks.id, refs.map((r: { chunkId: number }) => r.chunkId))));
  const byId = new Map(rows.map((r) => [r.chunkId, r]));
  return refs.map((r: { no: number; title: string; url?: string; chunkId: number; documentId: number }) => {
    const c = byId.get(r.chunkId), same = c && c.documentId === r.documentId ? c : undefined;
    return { no: r.no, title: r.title, section: (same?.section?.path ?? []).join(" > "), text: same?.text ?? null, ...(r.url ? { url: r.url } : {}), file: !!same?.hasFile };
  });
}
/** 인용한 근거 `no`의 원본 파일. 인용하지 않았거나 올린 파일이 아니면 null */
export async function citedFile(ctx: Ctx, agentId: VerifiedAgentId, conversationId: number, seq: number, no: number): Promise<{ storageKey: string; filename: string } | null> {
  const ref = (await citedRefs(ctx, agentId, conversationId, seq)).find((r: { no: number }) => r.no === no);
  if (!ref) return null;
  const [d] = await publicDb(ctx).select({ storageKey: documents.storageKey, title: documents.title, config: sources.config }).from(documents).innerJoin(sources, eq(sources.id, documents.sourceId))
    .where(and(eq(documents.id, ref.documentId), eq(documents.agentId, agentId), eq(sources.agentId, agentId), eq(sources.type, "file"))).limit(1);
  if (!d?.storageKey) return null;
  return { storageKey: d.storageKey, filename: String(d.config?.filename || d.title || "file") };
}
