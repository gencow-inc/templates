/**
 * gencow/actions/preview.ts — 플레이그라운드의 질문·답변 테스트. 초안 설정으로 답하고, 대화는 관리자마다 따로다.
 * IP 속도 제한과 차단은 걸지 않는다. 사용자당 속도 제한(actions.run과 stream.ts의 teamRateLimit)과 하루 한도는 건다.
 * `previewAnswer`는 한 번에 받기(preview_ask)와 스트림(stream.ts)이 같이 쓴다.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { chunks, conversations, documents, messages } from "../schema";
import { HISTORY_PAGE, IDLE_END_MS, PREVIEW_ASK_MAX_OUTPUT_TOKENS, PREVIEW_ASK_TIMEOUT_MS, TURN_KEY_MAX } from "../constants";
import { getAi } from "../lib/ai";
import { publicMessage, runAnswer, runContinue, type AnswerHooks, type AnswerInput, type AnswerOutcome } from "../lib/answer/pipeline";
import { readConfig } from "../lib/config";
import { endConversation } from "../lib/conversations";
import { appSettings, guardrailRow, teamAgent, teamStores } from "../lib/data/team";
import type { MessageRow, VerifiedAgentId } from "../lib/data/types";
import { AppError, notFound } from "../lib/errors";
import type { Actor, Ctx } from "../lib/types";
import { S, defineAction } from "./lib";

export type PreviewInput = { agentId: number; conversationId?: number | null; turnKey: string; message: string; /** "이어서 보기": 끊긴 답의 순번 */ continueSeq?: number | null };
export type PreviewOptions = { hooks?: AnswerHooks; signal?: AbortSignal; generation?: AnswerInput["generation"] };

export async function previewAnswer(ctx: Ctx, actor: Actor, input: PreviewInput, o: PreviewOptions = {}): Promise<AnswerOutcome> {
  const { id, agent } = await teamAgent(ctx, actor, input.agentId, "agent.write");
  const g = await guardrailRow(ctx, id), s = await appSettings(ctx);
  try {
    const answer: AnswerInput = {
      agentId: id, config: readConfig(agent.draftConfig), owner: { userId: actor.userId, channel: "preview" },
      conversationId: input.conversationId ?? undefined, turnKey: input.turnKey, message: input.message,
      limits: { app: s?.dailyAnswerLimit ?? null, agent: g.dailyAnswerLimit, requireAgent: false }, maxMessageChars: g.maxMessageChars,
      stores: teamStores(ctx), ai: getAi(ctx), signal: o.signal, hooks: o.hooks, generation: o.generation,
    };
    if (input.continueSeq) {
      if (!input.conversationId) throw new AppError("VALIDATION_FAILED", "conversationId");
      return await runContinue({ ...answer, message: "", continueSeq: input.continueSeq });
    }
    return await runAnswer(answer);
  } catch (e) {
    // 관리 경로의 생성 실패 코드는 AI_UNAVAILABLE이다(3.8)
    if (e instanceof AppError && e.code === "GENERATION_FAILED") throw new AppError("AI_UNAVAILABLE", undefined, e.details);
    throw e;
  }
}

defineAction({
  name: "preview_ask", kind: "write", verb: "agent.write",
  input: S.obj({ agentId: S.int(), conversationId: S.nul(S.int()), turnKey: S.str({ maxLength: TURN_KEY_MAX }), message: S.str(), continueSeq: S.nul(S.int({ minimum: 1 })) }, ["agentId", "turnKey", "message"]),
  async handler(ctx, actor, i: PreviewInput) {
    // mutation의 30초 안에 끝나게 상한을 낮춘다. 화면은 스트림을 먼저 쓰고 이 경로는 예비다
    const outcome = await previewAnswer(ctx, actor, i, { generation: { maxOutputTokens: PREVIEW_ASK_MAX_OUTPUT_TOKENS, timeoutMs: PREVIEW_ASK_TIMEOUT_MS } });
    if (outcome.kind === "stopped") throw new AppError("AI_UNAVAILABLE");
    return outcome.result;
  },
});

/** 이 관리자의 이어지는 미리보기 대화(오래 쉰 것은 끝난 것과 같다) */
const myOpen = (agentId: VerifiedAgentId, userId: string) =>
  and(eq(conversations.agentId, agentId), eq(conversations.userId, userId), eq(conversations.channel, "preview"), eq(conversations.state, "ongoing"));

defineAction({
  name: "preview_history", kind: "read", verb: "agent.write", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i: { agentId: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    const [c] = await ctx.db.select({ id: conversations.id }).from(conversations)
      .where(and(myOpen(id, actor.userId), gte(conversations.lastMessageAt, new Date(Date.now() - IDLE_END_MS)))).orderBy(desc(conversations.lastMessageAt), desc(conversations.id)).limit(1);
    if (!c) return { conversationId: null, messages: [] };
    const rows: (MessageRow & { retrieved: number | null; revisedSourceId: number | null })[] = await ctx.db.select().from(messages)
      .where(and(eq(messages.agentId, id), eq(messages.conversationId, c.id))).orderBy(desc(messages.seq)).limit(HISTORY_PAGE);
    return {
      conversationId: c.id as number,
      messages: rows.reverse().map((m) => ({ ...publicMessage(m), messageId: m.id, noCitation: m.noCitation, retrieved: m.retrieved ?? null, revisedSourceId: m.revisedSourceId ?? null, errorCode: m.errorCode ?? null })),
    };
  },
});

defineAction({
  name: "preview_new", kind: "write", verb: "agent.write", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i: { agentId: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    const rows = await ctx.db.select({ id: conversations.id }).from(conversations).where(myOpen(id, actor.userId));
    for (const r of rows) await endConversation(ctx.db, id, r.id, "visitor");
    return { ok: true };
  },
});

defineAction({
  name: "preview_evidence", kind: "read", verb: "agent.read", input: S.obj({ agentId: S.int(), messageId: S.int() }, ["agentId", "messageId"]),
  async handler(ctx, actor, i: { agentId: number; messageId: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    // 내 미리보기의 AI 답만. 랜딩 대화의 근거는 대화 기록이 보인다
    const [hit] = await ctx.db.select({ m: messages }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.id, i.messageId), eq(messages.agentId, id), eq(messages.role, "assistant"), eq(conversations.agentId, id), eq(conversations.channel, "preview"), eq(conversations.userId, actor.userId))).limit(1);
    if (!hit) throw notFound();
    const refs = [...(hit.m.evidence ?? [])].sort((a, b) => a.no - b.no);
    const found: { id: number; documentId: number; sectionRef: { path: string[] }; text: string }[] = refs.length
      ? await ctx.db.select({ id: chunks.id, documentId: chunks.documentId, sectionRef: chunks.sectionRef, text: chunks.text }).from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId))
        .where(and(eq(chunks.agentId, id), eq(documents.agentId, id), inArray(chunks.id, refs.map((r) => r.chunkId))))
      : [];
    const byId = new Map(found.map((c) => [c.id, c]));
    return {
      state: hit.m.state, noCitation: hit.m.noCitation, retrieved: hit.m.retrieved ?? null,
      items: refs.map((r) => {
        const row = byId.get(r.chunkId), c = row && row.documentId === r.documentId ? row : undefined;
        return { no: r.no, title: r.title, section: (c?.sectionRef?.path ?? []).join(" > "), text: c?.text ?? null, cited: r.cited, url: r.url ?? null };
      }),
    };
  },
});
