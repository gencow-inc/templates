/**
 * gencow/lib/quota.ts — 하루 답변 한도, 사용량, 진행 중 1건.
 * 확인과 증가를 한 문장으로 해 동시 요청이 한도를 넘지 못하게 한다. 잠금 순서는 항상 앱 → 에이전트다.
 */
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { rateCounters, settings, usageDaily, visitors } from "../schema";
import { BUSY_TTL_MS, DAY_TZ } from "../constants";
import { dayIn } from "./pure";
import type { Limits, Owner, QuotaStore, ReserveResult, VerifiedAgentId } from "./data/types";
import { hitCounter } from "./ratelimit";

type Db = any;
/** 앱 전체 합계 행의 agentId */
export const APP_ROW = 0;
export const today = () => dayIn(DAY_TZ);

class Denied extends Error { constructor(public reason: "app_limit" | "agent_limit") { super(reason); } }

/** `answers < limit`일 때만 1 올린다. 첫 행의 삽입은 조건을 지나지 않으므로 부르기 전에 limit >= 1을 확인한다 */
async function bump(tx: Db, agentId: number, date: string, limit: number | null): Promise<boolean> {
  const r = await tx.insert(usageDaily).values({ agentId, date, answers: 1 })
    .onConflictDoUpdate({ target: [usageDaily.agentId, usageDaily.date], set: { answers: sql`${usageDaily.answers} + 1` }, ...(limit === null ? {} : { setWhere: lt(usageDaily.answers, limit) }) })
    .returning({ id: usageDaily.id });
  return r.length > 0;
}

export async function reserveAnswer(db: Db, agentId: VerifiedAgentId, limits: Limits, date = today()): Promise<ReserveResult> {
  if (limits.app === null) return { ok: false, reason: "app_limit_not_set" };
  if (limits.requireAgent && limits.agent === null) return { ok: false, reason: "agent_limit_not_set" };
  if (limits.app < 1) return { ok: false, reason: "app_limit" };
  if (limits.agent !== null && limits.agent < 1) return { ok: false, reason: "agent_limit" };
  try {
    await db.transaction(async (tx: Db) => {
      if (!(await bump(tx, APP_ROW, date, limits.app))) throw new Denied("app_limit");
      if (!(await bump(tx, agentId, date, limits.agent))) throw new Denied("agent_limit");
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof Denied) return { ok: false, reason: e.reason };
    throw e;
  }
}

/** 답 수가 아닌 수를 더한다. 앱 전체 행과 에이전트 행 둘 다 */
export async function addUsage(db: Db, agentId: number, add: { noBasis?: number; limited?: number; inputTokens?: number; outputTokens?: number }, date = today()) {
  const v = { noBasis: add.noBasis ?? 0, limited: add.limited ?? 0, inputTokens: add.inputTokens ?? 0, outputTokens: add.outputTokens ?? 0 };
  if (!v.noBasis && !v.limited && !v.inputTokens && !v.outputTokens) return;
  for (const id of [APP_ROW, agentId]) {
    await db.insert(usageDaily).values({ agentId: id, date, ...v }).onConflictDoUpdate({
      target: [usageDaily.agentId, usageDaily.date],
      set: { noBasis: sql`${usageDaily.noBasis} + ${v.noBasis}`, limited: sql`${usageDaily.limited} + ${v.limited}`, inputTokens: sql`${usageDaily.inputTokens} + ${v.inputTokens}`, outputTokens: sql`${usageDaily.outputTokens} + ${v.outputTokens}` },
    });
  }
}

/** 로그인한 사람의 진행 중 표시는 rate_counters의 한 칸을 만료 시각이 있는 잠금으로 쓴다. 게스트는 방문자 행에 둔다 */
const userBusyKey = (o: { userId: string; channel: string }) => `busy:${o.channel}:${o.userId}`;

export async function acquireBusy(db: Db, owner: Owner, turnKey: string): Promise<boolean> {
  if ("userId" in owner) return (await hitCounter(db, userBusyKey(owner), BUSY_TTL_MS / 1000)) === 1;
  const now = new Date(), until = new Date(now.getTime() + BUSY_TTL_MS);
  const r = await db.update(visitors).set({ busyUntil: until, busyTurnKey: turnKey })
    .where(and(eq(visitors.id, owner.visitorId), or(isNull(visitors.busyUntil), lt(visitors.busyUntil, now)))).returning({ id: visitors.id });
  return r.length > 0;
}
export async function releaseBusy(db: Db, owner: Owner, turnKey: string) {
  if ("userId" in owner) await db.delete(rateCounters).where(and(eq(rateCounters.key, userBusyKey(owner)), gt(rateCounters.count, 0)));
  else await db.update(visitors).set({ busyUntil: null, busyTurnKey: null }).where(and(eq(visitors.id, owner.visitorId), eq(visitors.busyTurnKey, turnKey)));
}

export async function setAiPaused(db: Db, reason: "credit" | null) {
  if (reason) await db.insert(settings).values({ id: 1, aiPausedReason: reason }).onConflictDoUpdate({ target: settings.id, set: { aiPausedReason: reason, updatedAt: new Date() } });
  else await db.update(settings).set({ aiPausedReason: null, updatedAt: new Date() }).where(and(eq(settings.id, 1), sql`${settings.aiPausedReason} is not null`));
}

export const quotaStore = (db: Db): QuotaStore => ({
  reserveAnswer: (a, l) => reserveAnswer(db, a, l),
  recordUsage: (a, u) => addUsage(db, a, { noBasis: u.noBasis ? 1 : 0, inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
  recordLimited: (a) => addUsage(db, a, { limited: 1 }),
  acquireBusy: (o, k) => acquireBusy(db, o, k),
  releaseBusy: (o, k) => releaseBusy(db, o, k),
  setAiPaused: (r) => setAiPaused(db, r),
});
