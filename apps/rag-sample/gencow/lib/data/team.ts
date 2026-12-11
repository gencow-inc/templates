/**
 * gencow/lib/data/team.ts — 관리자 접근 모듈. 로그인 세션의 `ctx.db`(행 단위 정책)만 쓴다. 부르는 곳은 로그인한 액션과 미리보기다.
 * 에이전트 번호는 `teamAgent`가 확인한 것만 쓴다(can() 뒤, 지운 에이전트는 없는 것).
 */
import { and, eq, isNull } from "drizzle-orm";
import { agents, agentGuardrails, settings } from "../../schema";
import { AppError, notFound } from "../errors";
import { check, type Verb } from "../roles";
import { conversationStore } from "../conversations";
import { quotaStore } from "../quota";
import { searchStore } from "../search";
import type { Actor, Ctx } from "../types";
import { asVerified, type AnswerStores, type VerifiedAgentId } from "./types";

export type AgentRow = typeof agents.$inferSelect;

export async function teamAgent(ctx: Ctx, actor: Actor, agentId: unknown, verb: Verb): Promise<{ id: VerifiedAgentId; agent: AgentRow }> {
  const d = check(actor, verb);
  if (!d.allow) throw new AppError(d.code);
  const n = Number(agentId);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  const [agent] = await ctx.db.select().from(agents).where(and(eq(agents.id, n), isNull(agents.deletedAt))).limit(1);
  if (!agent) throw notFound();
  return { id: asVerified(agent.id), agent };
}

export async function appSettings(ctx: Ctx) {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.id, 1)).limit(1);
  return row ?? null;
}
export async function guardrailRow(ctx: Ctx, agentId: VerifiedAgentId) {
  const [row] = await ctx.db.select().from(agentGuardrails).where(eq(agentGuardrails.agentId, agentId)).limit(1);
  if (!row) throw notFound();
  return row;
}

/** 답변 모듈이 받는 저장소(미리보기) */
export const teamStores = (ctx: Ctx): AnswerStores => ({
  search: searchStore(ctx.db), conversations: conversationStore(ctx.db), quota: quotaStore(ctx.db),
});
