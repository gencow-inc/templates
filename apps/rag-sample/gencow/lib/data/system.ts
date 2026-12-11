/**
 * gencow/lib/data/system.ts — 시스템 작업 모듈. 부르는 곳: 예약 실행, cron, 변환 워크플로.
 * 세션이 없는 경로의 `ctx.db`는 0건이라 여기서만 `ctx.unsafeDb`를 쓴다. 예약 인자는 작업 행 번호만 믿고 agentId는 그 행에서 읽는다.
 * DB 객체를 밖으로 내보내지 않는다. 내보내는 것은 작업 함수뿐이다.
 */
import { eq } from "drizzle-orm";
import { documents } from "../../schema";
import type { Ctx } from "../types";
import { runTick, sweepJobs, type JobEnv } from "../jobs";
// ingest.ts를 불러오는 것으로 "ingest", "agent_cleanup" 처리기가 등록된다
import { runConvert, sweepSources, type ConvertFn, type ConvertOutcome } from "../ingest";
// web/collect.ts를 불러오는 것으로 "web_discover", "web_resync" 처리기가 등록된다
import { sweepWebSources } from "../web/collect";
// maintenance.ts를 불러오는 것으로 "conversation_cleanup" 처리기가 등록된다
import { claimDaily, runDaily } from "../maintenance";
import { logError } from "../errors";
import { asVerified } from "./types";

function systemDb(ctx: Ctx): any {
  // gencow-allow-unsafe-db reason: 세션 없는 경로(예약 실행·cron·워크플로)는 행 단위 정책 때문에 ctx.db가 0건이다 scope: 작업 행에서 읽은 agentId의 데이터와 정리 작업 owner: rag-sample test: test/boundary.test.ts, test/ingest.test.ts
  const db = (ctx as any).unsafeDb;
  if (!db) throw new Error("system_db_unavailable");
  return db;
}
const env = (ctx: Ctx): JobEnv => ({
  db: systemDb(ctx), storage: ctx.storage, scheduler: ctx.scheduler, ai: ctx.ai, crawler: ctx.crawler, signal: ctx.signal,
  now: typeof ctx.now === "function" ? ctx.now : () => Date.now(),
});

export const runJobTick = (ctx: Ctx, input: { jobId?: number } = {}, opts?: Parameters<typeof runTick>[2]) => runTick(env(ctx), input, opts);
/** 15분 cron 안전망: 작업이 사라지거나 실패로 끝나 멈춘 자료를 먼저 정리한 뒤, 멈춘 사슬을 다시 시작한다 */
export const sweepIngestJobs = async (ctx: Ctx) => {
  const e = env(ctx), repaired = { ...(await sweepSources(e)), ...(await sweepWebSources(e)) };
  return { ...(await sweepJobs(e)), ...repaired };
};

/** HWPX 변환 워크플로. 인자는 문서 번호와 표만 믿고 agentId는 문서 행에서 읽는다. 표가 맞지 않으면 아무것도 하지 않는다 */
export async function runConvertDocument(ctx: Ctx, input: { documentId: number; token: string }, convert: ConvertFn): Promise<ConvertOutcome> {
  const e = env(ctx);
  const [row] = await e.db.select({ agentId: documents.agentId }).from(documents).where(eq(documents.id, input.documentId)).limit(1);
  if (!row) return { outcome: "stale", chunks: 0 };
  return runConvert(e, asVerified(row.agentId), input, convert);
}

/** 15분 틱: 멈춘 수집 다시 시작, 하루 한 번의 정리. 한 단계가 실패해도 나머지는 돈다 */
export async function runMaintenance(ctx: Ctx) {
  const e = env(ctx), out: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => { try { out[name] = await fn(); } catch (err) { logError(`maintenance:${name}`, err); out[name] = { error: true }; } };
  await step("ingest", () => sweepIngestJobs(ctx));
  await step("daily", async () => ((await claimDaily(e.db, e.now())) ? runDaily(e.db, e.now()) : "skipped"));
  return out;
}
