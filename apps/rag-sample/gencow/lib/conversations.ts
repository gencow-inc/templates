/**
 * gencow/lib/conversations.ts — 대화의 모든 변경이 지나는 한 곳.
 * `db`는 부르는 쪽(lib/data/*)이 정한다. 모든 함수는 확인한 agentId를 조건에 건다.
 */
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { conversations, messages, visitors } from "../schema";
import { clip } from "./pure";
import { channelOf, type AssistantInput, type Continuation, type ConversationRow, type ConversationStore, type MessageRow, type NewConversation, type Owner, type Turn, type VerifiedAgentId } from "./data/types";

type Db = any;
/** 게스트는 자기 방문자 행의 대화만, 로그인한 사람은 자기 user.id의 대화만(채널마다) */
export const ownerCond = (owner: Owner) => and(
  eq(conversations.channel, channelOf(owner)),
  "visitorId" in owner ? eq(conversations.visitorId, owner.visitorId) : eq(conversations.userId, owner.userId),
);
export const conversationTitle = (firstMessage: string) => clip(firstMessage.replace(/\s+/g, " ").trim(), 60);

export async function findConversation(db: Db, agentId: VerifiedAgentId, owner: Owner, id: number): Promise<ConversationRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select().from(conversations).where(and(eq(conversations.id, id), eq(conversations.agentId, agentId), ownerCond(owner))).limit(1);
  return row ?? null;
}

export async function findTurn(db: Db, agentId: VerifiedAgentId, owner: Owner, turnKey: string): Promise<Turn | null> {
  const [hit] = await db.select({ m: messages, c: conversations }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(messages.agentId, agentId), eq(messages.role, "visitor"), eq(messages.turnKey, turnKey), ownerCond(owner))).orderBy(desc(messages.id)).limit(1);
  if (!hit) return null;
  return { conversation: hit.c, visitor: hit.m, answer: await answerFor(db, hit.m.conversationId, hit.m.seq) };
}

/** 방문자 글 바로 뒤의 AI 답(다음 방문자 글 앞의 것) */
async function answerFor(db: Db, conversationId: number, visitorSeq: number): Promise<MessageRow | null> {
  const rows = await db.select().from(messages).where(and(eq(messages.conversationId, conversationId), sql`${messages.seq} > ${visitorSeq}`)).orderBy(asc(messages.seq)).limit(1);
  return rows[0]?.role === "assistant" ? rows[0] : null;
}

export async function createConversation(db: Db, agentId: VerifiedAgentId, input: NewConversation): Promise<ConversationRow> {
  const now = new Date();
  const [row] = await db.insert(conversations).values({
    agentId, channel: channelOf(input.owner), title: conversationTitle(input.title),
    visitorId: "visitorId" in input.owner ? input.owner.visitorId : null, userId: "userId" in input.owner ? input.owner.userId : null,
    ipHash: input.ipHash ?? null, startedAt: now, lastMessageAt: now,
  }).returning();
  return row;
}

/** 순번을 하나 올리고 글을 넣는다. 대화 행의 갱신이 같은 대화의 동시 쓰기를 줄 세운다 */
export async function insertMessage(tx: Db, agentId: VerifiedAgentId, conversationId: number, values: Record<string, unknown>): Promise<MessageRow> {
  const now = new Date();
  const [c] = await tx.update(conversations).set({ lastSeq: sql`${conversations.lastSeq} + 1`, lastMessageAt: now })
    .where(and(eq(conversations.id, conversationId), eq(conversations.agentId, agentId))).returning({ seq: conversations.lastSeq });
  if (!c) throw new Error("conversation_gone");
  const [m] = await tx.insert(messages).values({ ...values, agentId, conversationId, seq: c.seq, createdAt: now }).returning();
  return m;
}

export const appendVisitorMessage = (db: Db, agentId: VerifiedAgentId, conversationId: number, m: { content: string; turnKey: string }): Promise<MessageRow> =>
  db.transaction((tx: Db) => insertMessage(tx, agentId, conversationId, { role: "visitor", content: m.content, turnKey: m.turnKey }));

/** AI 답을 저장한다. 같은 질문의 앞선 실패·중단 답이 있으면 그 행을 고친다 */
export async function appendAssistantMessage(db: Db, agentId: VerifiedAgentId, conversationId: number, a: AssistantInput): Promise<MessageRow> {
  const { replyToSeq, ...v } = a;
  const values = {
    content: v.content, state: v.state, evidence: v.evidence ?? [], noCitation: v.noCitation ?? false, truncated: v.truncated ?? false, retrieved: v.retrieved ?? null,
    modelTier: v.modelTier ?? null, inputTokens: v.inputTokens ?? null, outputTokens: v.outputTokens ?? null, errorCode: v.errorCode ?? null,
  };
  return db.transaction(async (tx: Db) => {
    const prev = await answerFor(tx, conversationId, replyToSeq);
    if (prev && (prev.state === "error" || prev.state === "stopped")) {
      const [row] = await tx.update(messages).set({ ...values, createdAt: new Date() }).where(and(eq(messages.id, prev.id), eq(messages.agentId, agentId))).returning();
      await tx.update(conversations).set({ lastMessageAt: new Date() }).where(eq(conversations.id, conversationId));
      return row;
    }
    return insertMessage(tx, agentId, conversationId, { role: "assistant", ...values });
  }) as Promise<MessageRow>;
}

/** "이어서 보기"의 대상과 그 답이 응답한 방문자 질문 */
export async function continueTarget(db: Db, agentId: VerifiedAgentId, conversationId: number, seq: number) {
  const [answer]: MessageRow[] = await db.select().from(messages)
    .where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), eq(messages.seq, seq), eq(messages.role, "assistant"))).limit(1);
  if (!answer) return null;
  const [q]: MessageRow[] = await db.select().from(messages)
    .where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), eq(messages.role, "visitor"), lt(messages.seq, seq))).orderBy(desc(messages.seq)).limit(1);
  return q ? { answer, question: q.content } : null;
}

/** 끊긴 답 뒤에 이어 쓴 글을 덧붙인다. 덧붙인 횟수가 읽을 때와 같을 때만 쓴다(같은 답에 두 요청이 겹쳐 붙지 않는다) */
export async function appendContinuation(db: Db, agentId: VerifiedAgentId, conversationId: number, messageId: number, c: Continuation): Promise<MessageRow | null> {
  return db.transaction(async (tx: Db) => {
    const [row] = await tx.update(messages).set({
      content: sql`${messages.content} || ${c.text}`, evidence: c.evidence, noCitation: c.noCitation, truncated: c.truncated,
      inputTokens: sql`coalesce(${messages.inputTokens}, 0) + ${c.inputTokens ?? 0}`, outputTokens: sql`coalesce(${messages.outputTokens}, 0) + ${c.outputTokens ?? 0}`,
      continuations: sql`${messages.continuations} + 1`, continuedTurnKey: c.turnKey,
    }).where(and(eq(messages.id, messageId), eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), eq(messages.continuations, c.expect))).returning();
    if (row) await tx.update(conversations).set({ lastMessageAt: new Date() }).where(and(eq(conversations.id, conversationId), eq(conversations.agentId, agentId)));
    return row ?? null;
  }) as Promise<MessageRow | null>;
}

/** 답이 끝난(근거 있음·없음) 앞선 턴만 맥락으로 준다. 답이 없거나 실패한 질문은 뺀다 */
export async function loadHistory(db: Db, agentId: VerifiedAgentId, conversationId: number, turns: number, beforeSeq: number) {
  const rows: MessageRow[] = await db.select().from(messages)
    .where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), lt(messages.seq, beforeSeq)))
    .orderBy(desc(messages.seq)).limit(turns * 2 + 12);
  rows.reverse();
  const pairs: { role: "user" | "assistant"; content: string }[][] = [];
  let asked: string | null = null;
  for (const r of rows) {
    if (r.role === "visitor") { asked = r.content; continue; }
    if (asked !== null && (r.state === "answered" || r.state === "no_basis")) pairs.push([{ role: "user", content: asked }, { role: "assistant", content: r.content }]);
    asked = null;
  }
  return pairs.slice(-turns).flat();
}

// ── 대화 상태: ongoing → ended ─────────────────────────
const ended = (reason: "idle" | "visitor") => ({ state: "ended", endedAt: new Date(), endReason: reason });
export async function endConversation(db: Db, agentId: VerifiedAgentId, conversationId: number, reason: "idle" | "visitor") {
  await db.update(conversations).set(ended(reason)).where(and(eq(conversations.id, conversationId), eq(conversations.agentId, agentId), eq(conversations.state, "ongoing")));
}
/** 마지막 글이 `before`보다 오래된 진행 중 대화를 끝낸다 */
export async function endIdleConversations(db: Db, before: Date, limit: number): Promise<number> {
  const idle = and(eq(conversations.state, "ongoing"), lt(conversations.lastMessageAt, before));
  const rows = await db.select({ id: conversations.id }).from(conversations).where(idle).limit(limit);
  if (!rows.length) return 0;
  await db.update(conversations).set(ended("idle")).where(and(inArray(conversations.id, rows.map((r: any) => r.id)), idle));
  return rows.length;
}

export async function setFeedback(db: Db, agentId: VerifiedAgentId, conversationId: number, seq: number, value: "up" | "down" | null): Promise<boolean> {
  const r = await db.update(messages).set({ feedback: value })
    .where(and(eq(messages.agentId, agentId), eq(messages.conversationId, conversationId), eq(messages.seq, seq), eq(messages.role, "assistant"))).returning({ id: messages.id });
  return r.length > 0;
}

/** 대화 삭제는 이 함수 하나를 지난다(관리자의 삭제, 보관 정리, 에이전트 정리). 글·근거·평가를 지운다. usage_daily는 남긴다 */
export async function deleteConversations(db: Db, agentId: VerifiedAgentId, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  return db.transaction(async (tx: Db) => {
    const rows = await tx.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.agentId, agentId), inArray(conversations.id, ids)));
    const own: number[] = rows.map((r: any) => r.id);
    if (!own.length) return 0;
    await tx.delete(messages).where(and(eq(messages.agentId, agentId), inArray(messages.conversationId, own)));
    await tx.delete(conversations).where(and(eq(conversations.agentId, agentId), inArray(conversations.id, own)));
    return own.length;
  }) as Promise<number>;
}

/** 대화가 하나도 없는 오래된 방문자 행을 지운다. 차단한 방문자는 남긴다 */
export async function pruneVisitors(db: Db, before: Date, limit: number): Promise<number> {
  const rows = await db.select({ id: visitors.id }).from(visitors)
    .where(and(lt(visitors.lastSeenAt, before), sql`not exists (select 1 from ${conversations} c where c.visitor_id = ${visitors.id})`, sql`not exists (select 1 from blocks b where b.kind = 'visitor' and b.value = ${visitors.id}::text)`)).limit(limit);
  if (rows.length) await db.delete(visitors).where(inArray(visitors.id, rows.map((r: any) => r.id)));
  return rows.length;
}

export const conversationStore = (db: Db): ConversationStore => ({
  find: (a, o, id) => findConversation(db, a, o, id),
  findTurn: (a, o, k) => findTurn(db, a, o, k),
  create: (a, i) => createConversation(db, a, i),
  loadHistory: (a, id, n, before) => loadHistory(db, a, id, n, before),
  appendVisitorMessage: (a, id, m) => appendVisitorMessage(db, a, id, m),
  appendAssistantMessage: (a, id, m) => appendAssistantMessage(db, a, id, m),
  end: (a, id, r) => endConversation(db, a, id, r),
  continueTarget: (a, id, seq) => continueTarget(db, a, id, seq),
  appendContinuation: (a, id, mid, c) => appendContinuation(db, a, id, mid, c),
});
