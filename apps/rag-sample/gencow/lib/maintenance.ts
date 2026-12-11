/**
 * gencow/lib/maintenance.ts — 정리(M)와 "모든 대화 삭제". 묶음으로 나눠 DB 문장 제한과 실행 예산을 지킨다. `db`는 lib/data/system.ts가 준다.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { conversations, ingestJobs, settings } from "../schema";
import { CLEANUP_BATCH, CLEANUP_BUDGET_MS, IDLE_END_MS, MAINTENANCE_DAILY_MS, RATE_COUNTER_TTL_MS, VISITOR_RESUME_MS } from "../constants";
import { deleteConversations, endIdleConversations, pruneVisitors } from "./conversations";
import { pruneCounters } from "./ratelimit";
import { registerJob } from "./jobs";
import type { VerifiedAgentId } from "./data/types";

/** 지우기 전의 대화를 묶음으로. 그 뒤에 시작한 대화는 남는다 */
registerJob("conversation_cleanup", async (env, job, agentId) => {
  const before = new Date(String(job.args.before ?? job.createdAt));
  const rows = await env.db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.agentId, agentId), lt(conversations.startedAt, before))).orderBy(asc(conversations.id)).limit(CLEANUP_BATCH);
  const deleted = await deleteConversations(env.db, agentId, rows.map((r: any) => r.id));
  return { done: rows.length < CLEANUP_BATCH, counts: { deleted } };
});

/** 보관 기간이 지난 대화(마지막 글 기준). usage_daily는 남는다 */
export async function pruneRetention(db: any, days: number, now: number, until: number): Promise<number> {
  const before = new Date(now - days * 86_400_000);
  let total = 0;
  while (Date.now() < until) {
    const rows: { id: number; agentId: number }[] = await db.select({ id: conversations.id, agentId: conversations.agentId }).from(conversations).where(lt(conversations.lastMessageAt, before)).orderBy(asc(conversations.id)).limit(CLEANUP_BATCH);
    if (!rows.length) break;
    // 대상 행을 먼저 고른 뒤 행의 agentId로 부른다
    for (const agentId of new Set(rows.map((r) => r.agentId))) total += await deleteConversations(db, agentId as VerifiedAgentId, rows.filter((r) => r.agentId === agentId).map((r) => r.id));
    if (rows.length < CLEANUP_BATCH) break;
  }
  return total;
}

/** 하루 한 번의 일. 15분 틱 안에서 `maintenanceDailyAt`으로 거른다 */
export async function claimDaily(db: any, now: number): Promise<boolean> {
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const edge = new Date(now - MAINTENANCE_DAILY_MS);
  const r = await db.update(settings).set({ maintenanceDailyAt: new Date(now) }).where(and(eq(settings.id, 1), or(isNull(settings.maintenanceDailyAt), lt(settings.maintenanceDailyAt, edge)))).returning({ id: settings.id });
  return r.length > 0;
}

export async function runDaily(db: any, now: number) {
  const until = Date.now() + CLEANUP_BUDGET_MS;
  const [s] = await db.select().from(settings).where(eq(settings.id, 1)).limit(1);
  const out: Record<string, number> = {};
  out.idleEnded = await endIdleConversations(db, new Date(now - IDLE_END_MS), 1000);
  out.retention = s?.retentionDays ? await pruneRetention(db, s.retentionDays, now, until) : 0;
  out.counters = await pruneCounters(db, new Date(now - RATE_COUNTER_TTL_MS));
  out.visitors = await pruneVisitors(db, new Date(now - VISITOR_RESUME_MS), CLEANUP_BATCH);
  const done = await db.select({ id: ingestJobs.id }).from(ingestJobs).where(and(inArray(ingestJobs.state, ["done", "failed"]), isNotNull(ingestJobs.finishedAt), lt(ingestJobs.finishedAt, new Date(now - 7 * 86_400_000)))).limit(CLEANUP_BATCH);
  if (done.length) await db.delete(ingestJobs).where(inArray(ingestJobs.id, done.map((r: any) => r.id)));
  out.jobs = done.length;
  return out;
}
