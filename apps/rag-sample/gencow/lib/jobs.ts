/**
 * gencow/lib/jobs.ts — 작업 실행기: 임대, 시간 예산, 예약 실행 사슬, cron 안전망.
 * 규칙: 임대를 가진 한 실행만 쓴다. 쓰기 트랜잭션은 먼저 `lease.guard`를 부른다. 같은 작업이 겹쳐 돌거나 재배포로 끊겨도 결과가 같아야 한다.
 * 예약 작업 인자에는 작업 id만 넣는다. `agentId`는 작업 행에서 읽는다.
 * 이 파일은 DB를 직접 고르지 않는다: 줄에 넣기는 부르는 쪽의 db로, 실행은 lib/data/system.ts가 만든 환경으로 한다.
 */
import { and, asc, eq, gt, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { ingestJobs } from "../schema";
import { JOB_BACKOFF_SEC, LEASE_MS, MAX_JOB_FAILURES, RUN_BUDGET_MS } from "../constants";
import { logError } from "./errors";
import { rand } from "./pure";
import { asVerified, type VerifiedAgentId } from "./data/types";

export const TICK = "jobs.tick";
export type JobRow = typeof ingestJobs.$inferSelect;
export type JobKind = "ingest" | "web_discover" | "web_resync" | "agent_cleanup" | "conversation_cleanup";
export type Scheduler = { runAfter: (delayMs: number, name: string, args: any, opts?: { dedupeKey?: string }) => unknown };

/** 처리기가 받는 환경. 시스템 모듈(lib/data/system.ts)만 만든다 */
export type JobEnv = {
  db: any;
  storage: any;
  scheduler: Scheduler;
  /** 가짜를 꽂는 자리(시험). 비면 lib/ai.ts의 getAi */
  ai?: any;
  crawler?: any;
  signal?: AbortSignal;
  now: () => number;
};
export type BatchResult = { cursor?: Record<string, unknown>; done: boolean; counts?: Record<string, number>; /** 끝나지 않았고 이 시간 뒤에 이어 한다(바깥 작업을 기다릴 때) */ waitMs?: number };
export type Lease = {
  jobId: number; runId: string;
  /** 쓰기 트랜잭션 안에서 가장 먼저 부른다. 임대가 내 것이 아니면 LeaseLost를 던져 트랜잭션을 되돌린다 */
  guard: (tx: any) => Promise<void>;
};
export type JobHandler = (env: JobEnv, job: JobRow, agentId: VerifiedAgentId, lease: Lease) => Promise<BatchResult>;

export class LeaseLost extends Error { constructor() { super("lease_lost"); } }
/** 작업 단위로 멈춰야 하는 실패(예: AI 크레딧 없음). code는 lastError에 남는다. 자료 내용을 넣지 않는다 */
export class JobError extends Error { constructor(public code: string) { super(code); } }

const HANDLERS: Partial<Record<JobKind, JobHandler>> = {};
export function registerJob(kind: JobKind, handler: JobHandler) { HANDLERS[kind] = handler; }

const OPEN = ["queued", "running"];

/** 다음 실행을 예약한다. 같은 (작업, 실행 횟수)의 예약은 한 번만 실행된다 */
export function kick(scheduler: Scheduler, job: Pick<JobRow, "id" | "runs">, delayMs = 0, tag = "") {
  try { scheduler.runAfter(Math.max(Math.round(delayMs), 0), TICK, { jobId: job.id }, { dedupeKey: `rag-job:${job.id}:${job.runs}${tag ? ":" + tag : ""}` }); }
  catch { console.warn("[jobs] 예약 실패. 다음 cron 틱이 이어 한다:", job.id); }
}

/** 작업을 넣는다. 같은 dedupe의 끝나지 않은 작업이 있으면 그 작업을 돌려준다. `db`는 팀 세션 또는 시스템 */
export async function enqueueJob(db: any, scheduler: Scheduler, j: { agentId: number; kind: JobKind; dedupe: string; sourceId?: number; args?: Record<string, unknown>; delayMs?: number }, now = Date.now()): Promise<JobRow> {
  const [created] = await db.insert(ingestJobs).values({ agentId: j.agentId, sourceId: j.sourceId ?? null, kind: j.kind, dedupe: j.dedupe, args: j.args ?? {}, nextRunAt: new Date(now + Math.max(j.delayMs ?? 0, 0)), createdAt: new Date(now), updatedAt: new Date(now) })
    .onConflictDoNothing().returning();
  let job: JobRow | undefined = created;
  if (!job) {
    [job] = await db.select().from(ingestJobs).where(and(eq(ingestJobs.dedupe, j.dedupe), inArray(ingestJobs.state, OPEN))).limit(1);
    // 도는 중인 작업이 끝나기 직전에 새 일이 들어온 경우를 위해, 다음 실행에서 다시 보게 표시한다
    if (job) [job] = await db.update(ingestJobs).set({ args: sql`${ingestJobs.args} || '{"again":true}'::jsonb`, nextRunAt: new Date(now), updatedAt: new Date(now) }).where(eq(ingestJobs.id, job.id)).returning();
  }
  if (!job) throw new Error("작업을 넣지 못했습니다");
  kick(scheduler, job, Math.max(new Date(job.nextRunAt).getTime() - now, 0), created ? "" : `again${now}`);
  return job;
}

/** 때가 된 작업 하나의 임대를 잡는다. 같은 자료의 작업은 동시에 하나만 */
async function claim(env: JobEnv, runId: string, jobId?: number): Promise<JobRow | null> {
  const now = new Date(env.now()), exp = new Date(now.getTime() + LEASE_MS);
  return env.db.transaction(async (tx: any) => {
    const free = or(isNull(ingestJobs.leaseExpiresAt), lte(ingestJobs.leaseExpiresAt, now));
    const cands = await tx.select({ id: ingestJobs.id, agentId: ingestJobs.agentId, sourceId: ingestJobs.sourceId }).from(ingestJobs)
      .where(and(inArray(ingestJobs.state, OPEN), lte(ingestJobs.nextRunAt, now), free, jobId ? eq(ingestJobs.id, jobId) : sql`true`))
      .orderBy(asc(ingestJobs.nextRunAt), asc(ingestJobs.id)).limit(5);
    for (const c of cands) {
      await tx.execute(sql`select pg_advisory_xact_lock(7501, ${c.sourceId ?? c.agentId})`);
      if (c.sourceId) {
        const busy = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(eq(ingestJobs.sourceId, c.sourceId), ne(ingestJobs.id, c.id), gt(ingestJobs.leaseExpiresAt, now))).limit(1);
        if (busy.length) continue;
      }
      const got = await tx.update(ingestJobs).set({ leaseOwner: runId, leaseExpiresAt: exp, state: "running", runs: sql`${ingestJobs.runs} + 1`, updatedAt: now })
        .where(and(eq(ingestJobs.id, c.id), inArray(ingestJobs.state, OPEN), free)).returning();
      if (got.length) return got[0] as JobRow;
    }
    return null;
  });
}

const mine = (jobId: number, runId: string) => and(eq(ingestJobs.id, jobId), eq(ingestJobs.leaseOwner, runId));
async function renew(env: JobEnv, jobId: number, runId: string): Promise<boolean> {
  const now = env.now();
  const r = await env.db.update(ingestJobs).set({ leaseExpiresAt: new Date(now + LEASE_MS), updatedAt: new Date(now) }).where(and(mine(jobId, runId), gt(ingestJobs.leaseExpiresAt, new Date(now)))).returning({ id: ingestJobs.id });
  return r.length > 0;
}
const makeLease = (env: JobEnv, jobId: number, runId: string): Lease => ({
  jobId, runId,
  guard: async (tx: any) => {
    const ok = await tx.select({ id: ingestJobs.id }).from(ingestJobs).where(and(mine(jobId, runId), gt(ingestJobs.leaseExpiresAt, new Date(env.now())))).for("update").limit(1);
    if (!ok.length) throw new LeaseLost();
  },
});
const mergeCounts = (a: Record<string, number>, b?: Record<string, number>) => { const out = { ...a }; for (const [k, v] of Object.entries(b ?? {})) out[k] = (out[k] ?? 0) + v; return out; };

export type TickResult = { claimed: boolean; jobId?: number; batches: number; done?: boolean; stopped?: "budget" | "signal" | "lease_lost" | "wait" | "error" | "done"; ms: number };

export async function runTick(env: JobEnv, input: { jobId?: number } = {}, opts: { budgetMs?: number; maxBatches?: number; runId?: string } = {}): Promise<TickResult> {
  const started = env.now(), runId = opts.runId ?? rand(9), budget = opts.budgetMs ?? RUN_BUDGET_MS;
  let job = (await claim(env, runId, input.jobId)) as JobRow;
  if (!job) return { claimed: false, batches: 0, ms: env.now() - started };
  let batches = 0, stopped: TickResult["stopped"];
  const handler = HANDLERS[job.kind as JobKind], lease = makeLease(env, job.id, runId), agentId = asVerified(job.agentId);
  const release = (set: Record<string, unknown>): Promise<JobRow[]> => env.db.update(ingestJobs).set({ leaseOwner: null, leaseExpiresAt: null, updatedAt: new Date(env.now()), ...set }).where(mine(job.id, runId)).returning();
  const result = (extra: Partial<TickResult>): TickResult => ({ claimed: true, jobId: job.id, batches, ms: env.now() - started, ...extra });
  if (!handler) { await release({ state: "failed", lastError: "unknown_kind", finishedAt: new Date(env.now()) }); return result({ stopped: "error" }); }

  while (true) {
    if (env.signal?.aborted) { stopped = "signal"; break; }
    if (env.now() - started >= budget) { stopped = "budget"; break; }
    if (opts.maxBatches !== undefined && batches >= opts.maxBatches) { stopped = "budget"; break; }
    if (!(await renew(env, job.id, runId))) { stopped = "lease_lost"; break; }
    // "다시 보라"는 표시는 이 묶음을 시작하며 지운다. 묶음 중에 다시 세워지면 끝낼 때 한 번 더 돈다
    if (job.args?.again) [job] = await env.db.update(ingestJobs).set({ args: sql`${ingestJobs.args} - 'again'` }).where(mine(job.id, runId)).returning();
    let res: BatchResult;
    try { res = await handler(env, job, agentId, lease); }
    catch (e) {
      if (e instanceof LeaseLost) { stopped = "lease_lost"; break; }
      const failures = job.failures + 1, code = e instanceof JobError ? e.code : "batch_failed";
      if (!(e instanceof JobError)) logError(`jobs:${job.kind}`, e, String(job.id));
      if (failures >= MAX_JOB_FAILURES) await release({ state: "failed", failures, lastError: code, finishedAt: new Date(env.now()) });
      else {
        const wait = JOB_BACKOFF_SEC[Math.min(failures - 1, JOB_BACKOFF_SEC.length - 1)] * 1000;
        const r = await release({ failures, lastError: code, nextRunAt: new Date(env.now() + wait) });
        if (r.length) kick(env.scheduler, r[0], wait + 200);
      }
      return result({ stopped: "error" });
    }
    batches++;
    const [saved] = await env.db.update(ingestJobs).set({ cursor: res.cursor ?? job.cursor, counts: mergeCounts(job.counts, res.counts), failures: 0, lastError: null, updatedAt: new Date(env.now()) }).where(mine(job.id, runId)).returning();
    if (!saved) { stopped = "lease_lost"; break; }
    job = saved as JobRow;
    if (res.done) {
      // "다시 보라" 표시가 그 사이에 섰으면 끝내지 않는다
      const r = await env.db.update(ingestJobs).set({ state: "done", leaseOwner: null, leaseExpiresAt: null, finishedAt: new Date(env.now()), updatedAt: new Date(env.now()) })
        .where(and(mine(job.id, runId), sql`not (${ingestJobs.args} ? 'again')`)).returning();
      if (r.length) return result({ done: true, stopped: "done" });
      [job] = await env.db.select().from(ingestJobs).where(eq(ingestJobs.id, job.id));
      continue;
    }
    if (res.waitMs) {
      const r = await release({ nextRunAt: new Date(env.now() + res.waitMs) });
      if (r.length) kick(env.scheduler, r[0], res.waitMs + 100);
      return result({ stopped: "wait", done: false });
    }
  }
  if (stopped === "lease_lost") return result({ stopped });
  const r = await release({});
  if (r.length) kick(env.scheduler, r[0]);
  return result({ done: false, stopped });
}

/** 15분 cron 안전망: 때가 됐고 임대가 풀린 작업의 사슬을 다시 시작한다 */
export async function sweepJobs(env: JobEnv): Promise<{ restarted: number }> {
  const now = new Date(env.now());
  const idle = await env.db.select({ id: ingestJobs.id, runs: ingestJobs.runs }).from(ingestJobs)
    .where(and(inArray(ingestJobs.state, OPEN), lte(ingestJobs.nextRunAt, now), or(isNull(ingestJobs.leaseExpiresAt), lte(ingestJobs.leaseExpiresAt, now)))).limit(50);
  for (const j of idle) kick(env.scheduler, j, 0, `sweep${Math.floor(now.getTime() / 60_000)}`);
  return { restarted: idle.length };
}
