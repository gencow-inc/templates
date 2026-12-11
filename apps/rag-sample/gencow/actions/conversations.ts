/**
 * gencow/actions/conversations.ts — 대화 기록, 거르기, 내용 검색, 답 고치기, 삭제. 랜딩에서 게스트와 사용자가 나눈 대화를 관리자가 본다.
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import { blocks, chunks, conversations, documents, messages, sources } from "../schema";
import { user } from "../schema-auth";
import { BULK_MAX, DAY_TZ, LIST_PAGE, SEARCH_MIN_CHARS, SEARCH_RANGE_MAX_DAYS } from "../constants";
import { AppError, invalid, notFound } from "../lib/errors";
import { audit } from "../lib/audit";
import { deleteConversations } from "../lib/conversations";
import { addDays, cleanName, clip, dayIn, dayStartUtc, nfc } from "../lib/pure";
import { enqueueJob } from "../lib/jobs";
import { teamAgent } from "../lib/data/team";
import { auditActor, type Ctx } from "../lib/types";
import type { VerifiedAgentId } from "../lib/data/types";
import { saveQaSource } from "./sources";
import { S, defineAction } from "./lib";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 기간: 날짜(DAY_TZ) 두 개. 기본은 최근 7일. 최대 366일 */
export function dayRange(from?: string, to?: string, defaultDays = 7) {
  const end = to ?? dayIn(DAY_TZ), start = from ?? addDays(end, -(defaultDays - 1));
  if (!DAY.test(start) || !DAY.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) throw invalid("기간이 올바르지 않습니다.");
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
  if (days < 1) throw invalid("시작일이 끝나는 날보다 늦습니다.");
  if (days > SEARCH_RANGE_MAX_DAYS) throw invalid(`기간은 ${SEARCH_RANGE_MAX_DAYS}일까지입니다.`);
  return { from: start, to: end, days, since: dayStartUtc(DAY_TZ, start), until: dayStartUtc(DAY_TZ, addDays(end, 1)) };
}
/** `%`, `_`, `\`를 글자로 */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

const msgExists = (cond: SQL) => sql`exists (select 1 from messages m where m.conversation_id = ${conversations.id} and m.agent_id = ${conversations.agentId} and ${cond})`;
const QUICK: Record<string, SQL> = { no_basis: msgExists(sql`m.state = 'no_basis'`), down: msgExists(sql`m.feedback = 'down'`) };

type Filters = {
  from?: string; to?: string; /** 게스트 / 로그인한 사용자 */ who?: "guest" | "user"; /** 사용자의 이름이나 이메일 일부 */ user?: string;
  channel?: "chat" | "preview"; state?: "ongoing" | "ended"; feedback?: "up" | "down"; answer?: "no_basis" | "no_citation" | "error";
  revised?: "yes" | "no"; fix?: "no_basis" | "down"; conversationId?: number; quick?: "no_basis" | "down";
};
const FILTER_SCHEMA = S.obj({
  from: S.str({ maxLength: 10 }), to: S.str({ maxLength: 10 }), who: S.enm(["guest", "user"]), user: S.str({ maxLength: 254 }), channel: S.enm(["chat", "preview"]), state: S.enm(["ongoing", "ended"]), feedback: S.enm(["up", "down"]),
  answer: S.enm(["no_basis", "no_citation", "error"]), revised: S.enm(["yes", "no"]), fix: S.enm(["no_basis", "down"]), conversationId: S.int(), quick: S.enm(["no_basis", "down"]),
});

function conditions(db: any, agentId: VerifiedAgentId, f: Filters, q: string | null, range: ReturnType<typeof dayRange>): SQL[] {
  // 대화 번호를 정확히 찾을 때는 기간과 채널을 걸지 않는다
  if (f.conversationId) return [eq(conversations.agentId, agentId), eq(conversations.id, f.conversationId)];
  const c: SQL[] = [eq(conversations.agentId, agentId), gte(conversations.lastMessageAt, range.since), lt(conversations.lastMessageAt, range.until)];
  c.push(eq(conversations.channel, f.channel ?? "chat"));
  if (f.who) c.push(f.who === "guest" ? isNotNull(conversations.visitorId) : isNotNull(conversations.userId));
  if (f.user?.trim()) { const like = "%" + likeEscape(f.user.trim()) + "%"; c.push(inArray(conversations.userId, db.select({ id: user.id }).from(user).where(or(ilike(user.name, like), ilike(user.email, like))))); }
  if (f.state) c.push(eq(conversations.state, f.state));
  if (f.feedback) c.push(msgExists(sql`m.feedback = ${f.feedback}`));
  if (f.answer === "no_basis") c.push(msgExists(sql`m.state = 'no_basis'`));
  if (f.answer === "error") c.push(msgExists(sql`m.state = 'error'`));
  if (f.answer === "no_citation") c.push(msgExists(sql`m.no_citation`));
  if (f.revised) { const r = msgExists(sql`m.revised_source_id is not null`); c.push(f.revised === "yes" ? r : sql`not ${r}`); }
  // 분석의 "고칠 것": 그 조건의 답 가운데 아직 고치지 않은 것이 하나라도 있는 대화
  if (f.fix === "no_basis") c.push(msgExists(sql`m.role = 'assistant' and m.state = 'no_basis' and m.revised_source_id is null`));
  if (f.fix === "down") c.push(msgExists(sql`m.role = 'assistant' and m.feedback = 'down' and m.revised_source_id is null`));
  if (q) c.push(msgExists(sql`m.content ilike ${"%" + likeEscape(q) + "%"}`));
  return c;
}

/** 맞은 글의 앞뒤. 화면이 위치를 강조한다(HTML을 만들지 않는다) */
export function excerpt(text: string, q: string): string {
  const flat = text.replace(/\s+/g, " "), at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return clip(flat, 120);
  const start = Math.max(0, at - 40);
  return (start ? "…" : "") + clip(flat.slice(start), 120);
}

defineAction({
  name: "conversation_list", kind: "read", verb: "conversation.read",
  input: S.obj({ agentId: S.int(), filters: FILTER_SCHEMA, q: S.str({ maxLength: 200 }), page: S.int({ minimum: 1 }) }, ["agentId"]),
  async handler(ctx, actor, i: { agentId: number; filters?: Filters; q?: string; page?: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "conversation.read");
    const f = i.filters ?? {}, range = dayRange(f.from, f.to);
    const q = i.q?.trim() ? nfc(i.q.trim()) : null;
    if (q && [...q].length < SEARCH_MIN_CHARS) throw invalid(`검색어는 ${SEARCH_MIN_CHARS}글자 이상이어야 합니다.`);
    const base = conditions(ctx.db, id, f, q, range);
    const where = and(...base, ...(f.quick ? [QUICK[f.quick]] : []));
    const page = i.page ?? 1;
    const countOf = async (...extra: SQL[]) => Number((await ctx.db.select({ n: count() }).from(conversations).where(and(...base, ...extra)))[0].n);
    const [rows, total, all, noBasis, down] = await Promise.all([
      ctx.db.select().from(conversations).where(where).orderBy(desc(conversations.lastMessageAt), desc(conversations.id)).limit(LIST_PAGE).offset((page - 1) * LIST_PAGE),
      countOf(...(f.quick ? [QUICK[f.quick]] : [])), countOf(), countOf(QUICK.no_basis), countOf(QUICK.down),
    ]);
    const ids: number[] = rows.map((r: any) => r.id);
    const msgs = ids.length ? await ctx.db.select({ conversationId: messages.conversationId, seq: messages.seq, role: messages.role, content: messages.content, state: messages.state, feedback: messages.feedback, noCitation: messages.noCitation })
      .from(messages).where(and(eq(messages.agentId, id), inArray(messages.conversationId, ids))).orderBy(asc(messages.seq)) : [];
    const people = await userNames(ctx, rows.map((r: any) => r.userId));
    return {
      items: rows.map((c: any) => {
        const mine = msgs.filter((m: any) => m.conversationId === c.id);
        const lastAnswer = [...mine].reverse().find((m: any) => m.role === "assistant");
        const hit = q ? mine.find((m: any) => m.content.toLowerCase().includes(q.toLowerCase())) : null;
        return {
          id: c.id, title: c.title, channel: c.channel, state: c.state, who: whoOf(c, people), startedAt: c.startedAt.toISOString(), lastMessageAt: c.lastMessageAt.toISOString(),
          preview: lastAnswer ? clip(lastAnswer.content.replace(/\s+/g, " "), 100) : "", match: hit ? excerpt(hit.content, q!) : null,
          badges: { noBasis: mine.some((m: any) => m.state === "no_basis"), down: mine.some((m: any) => m.feedback === "down"), noCitation: mine.some((m: any) => m.noCitation), error: mine.some((m: any) => m.state === "error") },
        };
      }),
      total, page, pageSize: LIST_PAGE, quick: { all, noBasis, down }, range: { from: range.from, to: range.to }, q,
    };
  },
});

export type Who = { kind: "guest"; no: number | null } | { kind: "user"; id: string; name: string; email: string };
async function userNames(ctx: Ctx, ids: (string | null)[]) {
  const list = [...new Set(ids.filter(Boolean))] as string[];
  const rows = list.length ? await ctx.db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, list)) : [];
  return new Map<string, { name: string; email: string }>(rows.map((r: any) => [r.id, { name: r.name ?? "", email: r.email ?? "" }]));
}
const whoOf = (c: { userId: string | null; visitorId: number | null }, people: Map<string, { name: string; email: string }>): Who =>
  (c.userId ? { kind: "user", id: c.userId, name: people.get(c.userId)?.name ?? "", email: people.get(c.userId)?.email ?? "" } : { kind: "guest", no: c.visitorId });

/** 근거에 붙일 발췌. 문서나 조각이 없어졌으면 제목만 남는다 */
async function excerpts(ctx: Ctx, agentId: VerifiedAgentId, chunkIds: number[]) {
  if (!chunkIds.length) return new Map<number, string>();
  const rows = await ctx.db.select({ id: chunks.id, text: chunks.text }).from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId)).where(and(eq(chunks.agentId, agentId), inArray(chunks.id, chunkIds)));
  return new Map<number, string>(rows.map((r: any) => [r.id, clip(r.text, 300)]));
}

async function conversationRow(ctx: Ctx, agentId: VerifiedAgentId, conversationId: number) {
  const [c] = await ctx.db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.agentId, agentId))).limit(1);
  if (!c) throw notFound();
  return c;
}

defineAction({
  name: "conversation_get", kind: "read", verb: "conversation.read", input: S.obj({ agentId: S.int(), conversationId: S.int() }, ["agentId", "conversationId"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "conversation.read");
    const c = await conversationRow(ctx, id, i.conversationId);
    const msgs = await ctx.db.select().from(messages).where(and(eq(messages.agentId, id), eq(messages.conversationId, c.id))).orderBy(asc(messages.seq));
    const text = await excerpts(ctx, id, msgs.flatMap((m: any) => (m.evidence ?? []).map((e: any) => e.chunkId)));
    const revisedIds = msgs.map((m: any) => m.revisedSourceId).filter(Boolean);
    const qaIds = msgs.flatMap((m: any) => (m.evidence ?? []).map((e: any) => e.documentId));
    const qaDocs = qaIds.length ? await ctx.db.select({ documentId: documents.id, sourceId: sources.id, title: sources.title }).from(documents).innerJoin(sources, eq(sources.id, documents.sourceId)).where(and(eq(documents.agentId, id), eq(sources.type, "qa"), inArray(documents.id, qaIds))) : [];
    const alive = revisedIds.length ? await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.agentId, id), inArray(sources.id, revisedIds))) : [];
    const aliveIds = new Set(alive.map((s: any) => s.id));
    const blockRows = await ctx.db.select().from(blocks).where(eq(blocks.agentId, id));
    const blocked = (kind: string, value: string | null) => !!value && blockRows.some((b: any) => b.kind === kind && b.value === value);
    const sum = (k: "inputTokens" | "outputTokens") => msgs.reduce((n: number, m: any) => n + (m[k] ?? 0), 0);
    return {
      id: c.id, title: c.title, channel: c.channel, state: c.state, endReason: c.endReason, who: whoOf(c, await userNames(ctx, [c.userId])), startedAt: c.startedAt.toISOString(), lastMessageAt: c.lastMessageAt.toISOString(),
      messageCount: msgs.length,
      hasIp: !!c.ipHash, blocked: { visitor: blocked("visitor", c.visitorId ? String(c.visitorId) : null), user: blocked("user", c.userId), ip: blocked("ip", c.ipHash) },
      modelTiers: [...new Set(msgs.map((m: any) => m.modelTier).filter(Boolean))], tokens: { input: sum("inputTokens"), output: sum("outputTokens") },
      messages: msgs.map((m: any) => ({
        id: m.id, seq: m.seq, role: m.role, content: m.content, state: m.state, noCitation: m.noCitation, truncated: m.truncated, feedback: m.feedback, retrieved: m.retrieved, errorCode: m.errorCode, at: m.createdAt.toISOString(),
        evidence: (m.evidence ?? []).map((e: any) => ({ no: e.no, title: e.title, cited: e.cited, url: e.url ?? null, excerpt: text.get(e.chunkId) ?? null })),
        revisedSourceId: m.revisedSourceId && aliveIds.has(m.revisedSourceId) ? m.revisedSourceId : null,
        linkedQa: qaDocs.filter((d: any) => (m.evidence ?? []).some((e: any) => e.documentId === d.documentId)).map((d: any) => ({ sourceId: d.sourceId, title: d.title })),
      })),
    };
  },
});

defineAction({
  name: "message_revise", kind: "write", verb: "conversation.moderate",
  input: S.obj({ agentId: S.int(), messageId: S.int(), title: S.str({ maxLength: 400 }), questions: S.arr(S.str({ maxLength: 4000 })), answer: S.str({ maxLength: 600_000 }) }, ["agentId", "messageId", "title", "questions", "answer"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "conversation.moderate");
    const [m] = await ctx.db.select().from(messages).where(and(eq(messages.id, i.messageId), eq(messages.agentId, id), eq(messages.role, "assistant"))).limit(1);
    if (!m) throw notFound();
    // 이미 고친 답이면 같은 자료를 고친다. 그 자료가 지워졌으면 새로 만든다
    const [existing] = m.revisedSourceId ? await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.id, m.revisedSourceId), eq(sources.agentId, id), eq(sources.type, "qa"))) : [];
    const { sourceId } = await saveQaSource(ctx, actor, id, { sourceId: existing?.id, title: i.title, questions: i.questions, answer: i.answer });
    await ctx.db.update(messages).set({ revisedSourceId: sourceId }).where(and(eq(messages.id, m.id), eq(messages.agentId, id)));
    return { sourceId };
  },
});

defineAction({
  name: "conversation_delete", kind: "write", verb: "conversation.moderate", input: S.obj({ agentId: S.int(), conversationIds: S.arr(S.int(), { maxItems: BULK_MAX }) }, ["agentId", "conversationIds"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "conversation.moderate");
    const deleted = await deleteConversations(ctx.db, id, i.conversationIds);
    if (deleted) await audit(ctx.db, auditActor(actor), "conversation.delete", { agentId: id, detail: { count: deleted } });
    return { deleted };
  },
});

defineAction({
  name: "conversation_delete_all", kind: "write", verb: "conversation.delete_all", input: S.obj({ agentId: S.int(), confirmName: S.str({ maxLength: 400 }) }, ["agentId", "confirmName"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await teamAgent(ctx, actor, i.agentId, "conversation.delete_all");
    if (cleanName(i.confirmName) !== agent.name) throw new AppError("CONFIRM_MISMATCH");
    await audit(ctx.db, auditActor(actor), "conversation.delete_all", { agentId: id });
    // 지금까지의 대화만 지운다. 그 뒤에 시작한 대화는 남는다
    const before = new Date().toISOString();
    await enqueueJob(ctx.db, ctx.scheduler, { agentId: id, kind: "conversation_cleanup", dedupe: `conversation_cleanup:${id}:${before}`, args: { before } });
    return { queued: true };
  },
});
