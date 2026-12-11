/**
 * test/harness.ts — 통합 시험 도구. PGlite(PostgreSQL + pgvector)에 현재 스키마를 만든다.
 * 세 평면을 흉내 낸다:
 *   세션      ctx.db = 정책이 적용되는 낮은 권한 역할 + app.user_id (관리자의 액션과 미리보기)
 *   시스템    ctx.unsafeDb = 정책을 건너뛴다
 *   세션 없음 ctx.db가 app.user_id 없이 정책을 받는다 → 0건 (게스트, 예약 실행, cron)
 * 클라우드의 같은 동작은 dev 배포에서 확인한다(로컬 런타임은 정책을 강제하지 않는다).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { drizzle } from "drizzle-orm/pglite";
import { pushSchema } from "drizzle-kit/api-postgres";
import { eq } from "drizzle-orm";
import { RAG_FN_NAMES, RAG_FN_SQL } from "../gencow/lib/rls.ts";
import * as core from "../gencow/schema.ts";
import * as authSchema from "../gencow/schema-auth.ts";
import { loadActor, runAction } from "../gencow/actions/runner.ts";
import { AppError } from "../gencow/lib/errors.ts";
import { TICK } from "../gencow/lib/jobs.ts";
import { runJobTick } from "../gencow/lib/data/system.ts";
import { fakeEmbed } from "../gencow/lib/ai-fake.ts";
import { tsvSql } from "../gencow/lib/tsv.ts";
import { qaKey } from "../gencow/lib/pure.ts";
import type { AiClient, CompleteInput } from "../gencow/lib/ai.ts";
import "../gencow/actions/all.ts";
export { fakeEmbed, eq, core, authSchema };

export const schema = { ...core, ...authSchema };
export const APP_URL = "https://app.example.test";
process.env.APP_PUBLIC_URL = APP_URL;

export const RLS_ROLE = "rag_app";
export const newPg = () => new PGlite({ extensions: { vector } });
async function grant(pg: PGlite) {
  await pg.exec(`DO $$ BEGIN IF NOT EXISTS (select 1 from pg_roles where rolname = '${RLS_ROLE}') THEN CREATE ROLE ${RLS_ROLE} NOLOGIN; END IF; END $$;
    GRANT USAGE ON SCHEMA public TO ${RLS_ROLE}; GRANT ALL ON ALL TABLES IN SCHEMA public TO ${RLS_ROLE}; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${RLS_ROLE};
    ${RAG_FN_NAMES.map((f) => `GRANT EXECUTE ON FUNCTION ${f}() TO ${RLS_ROLE};`).join(" ")}`);
}
export async function applySchema(pg: PGlite) {
  await pg.exec("create extension if not exists vector");
  for (const stmt of RAG_FN_SQL.split("--> statement-breakpoint")) await pg.exec(stmt);
  const r: any = await pushSchema(schema as any, drizzle({ client: pg }) as any);
  await r.apply();
  await grant(pg);
}
export async function applyMigrations(pg: PGlite) {
  await pg.exec("create extension if not exists vector");
  const root = join(import.meta.dirname, "../gencow/migrations");
  for (const d of readdirSync(root).sort()) for (const stmt of readFileSync(join(root, d, "migration.sql"), "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await pg.exec(stmt);
  await grant(pg);
}

const userScope = new AsyncLocalStorage<{ userId: string }>();
const locks = new WeakMap<PGlite, Promise<unknown>>();
const serialize = <T,>(pg: PGlite, fn: () => Promise<T>): Promise<T> => { const prev = locks.get(pg) ?? Promise.resolve(); const next = prev.then(fn, fn); locks.set(pg, next.catch(() => {})); return next; };
/** mode "app": 정책이 적용되는 역할 + app.user_id. "anon": 같은 역할, 사용자 없음. "system": 정책을 건너뛴다 */
function scoped(pg: PGlite, mode: "app" | "anon" | "system"): PGlite {
  const prelude = async () => {
    if (mode === "system") { await pg.exec("RESET ROLE"); return; }
    await pg.exec(`SET ROLE ${RLS_ROLE}`);
    await pg.query("select set_config('app.user_id', $1, false)", [mode === "app" ? userScope.getStore()?.userId ?? "" : ""]);
  };
  return new Proxy(pg, { get(target, prop) {
    if (prop === "query" || prop === "exec") return (...a: any[]) => serialize(target, async () => { await prelude(); return (target as any)[prop](...a); });
    if (prop === "transaction") return (fn: any) => serialize(target, async () => { await prelude(); return target.transaction(fn); });
    const v = Reflect.get(target, prop, target); return typeof v === "function" ? v.bind(target) : v;
  } });
}

export function fakeStorage() {
  const files = new Map<string, { buffer: Buffer; type: string; name: string }>();
  let seq = 0;
  return {
    files,
    async store(file: Blob & { name?: string }, name?: string) { const id = `st_${++seq}`; files.set(id, { buffer: Buffer.from(await file.arrayBuffer()), type: file.type, name: name ?? file.name ?? id }); return id; },
    async storeBuffer(buf: Buffer | Uint8Array, name: string, type = "application/octet-stream") { const id = `st_${++seq}`; files.set(id, { buffer: Buffer.from(buf), type, name }); return id; },
    async get(id: string) { const f = files.get(id); return f ? { id, name: f.name, type: f.type, size: f.buffer.byteLength, buffer: f.buffer } : null; },
    async createReadGrant(id: string) { if (!files.has(id)) throw new Error("없는 파일"); return { url: `${APP_URL}/api/storage/${id}?grant=g`, expiresAt: new Date(Date.now() + 60_000).toISOString() }; },
    async delete(id: string) { files.delete(id); },
  };
}

export const httpError = (status: number) => Object.assign(new Error("provider failed sk-secret-do-not-log"), { status });

/** 대본을 받는 가짜 AI. 호출 수를 센다("거절한 요청의 AI 호출 0"의 근거) */
export type FakeScript = {
  /** 답 글. Error면 던진다 */
  reply: string | Error | ((o: CompleteInput) => string | Error);
  /** 스트림을 이 크기의 조각으로 낸다 */
  chunk: number;
  /** 출력 상한에서 끊긴 것처럼 끝낸다 */
  truncated?: boolean;
  /** 이 글자 수를 낸 뒤 실패한다 */
  failAfter?: number;
  /** 조각 사이의 지연 */
  delayMs: number;
  noStream?: boolean;
};
export function fakeAi(reply: FakeScript["reply"] = "답입니다 [1]") {
  const state = {
    script: { reply, chunk: 4, delayMs: 0 } as FakeScript,
    calls: [] as CompleteInput[], completeCalls: 0, streamCalls: 0, embedCalls: [] as string[][], rerankCalls: 0,
    embedError: null as Error | null, rerankError: null as Error | null,
    /** AI를 부른 횟수(임베딩 포함) */
    get total() { return state.completeCalls + state.streamCalls + state.embedCalls.length + state.rerankCalls; },
    reset() { state.calls = []; state.completeCalls = 0; state.streamCalls = 0; state.embedCalls = []; state.rerankCalls = 0; },
  };
  const text = (o: CompleteInput) => { const r = typeof state.script.reply === "function" ? state.script.reply(o) : state.script.reply; if (r instanceof Error) throw r; return r; };
  const client: AiClient = {
    async complete(o) { state.calls.push(o); state.completeCalls++; return { text: text(o), inputTokens: 100, outputTokens: 20, truncated: !!state.script.truncated }; },
    async *stream(o) {
      state.calls.push(o); state.streamCalls++;
      const t = text(o);
      for (let i = 0; i < t.length; i += state.script.chunk) {
        if (state.script.delayMs) await new Promise((r) => setTimeout(r, state.script.delayMs));
        if (o.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        if (state.script.failAfter !== undefined && i >= state.script.failAfter) throw httpError(500);
        yield t.slice(i, i + state.script.chunk);
      }
      o.onFinish?.({ inputTokens: 100, outputTokens: 20, truncated: !!state.script.truncated });
    },
    async embed(texts) { if (state.embedError) throw state.embedError; state.embedCalls.push(texts); return texts.map(fakeEmbed); },
  };
  return Object.assign(state, { client });
}

export function makeCtx(pg: PGlite) {
  const system = drizzle({ client: scoped(pg, "system"), schema } as any) as any;
  const sessionDb = drizzle({ client: scoped(pg, "app"), schema } as any) as any;
  const anonDb = drizzle({ client: scoped(pg, "anon"), schema } as any) as any;
  const queue: { delay: number; name: string; args: any; key?: string }[] = [], seenKeys = new Set<string>();
  const ai = fakeAi();
  const state = { clock: 0, workflows: [] as { name: string; args: any }[] };
  const base = {
    unsafeDb: system, storage: fakeStorage(), ai: ai.client, queue, seenKeys, state,
    scheduler: {
      runAfter(delay: number, name: string, args: any, opts?: { dedupeKey?: string }) {
        if (opts?.dedupeKey) { if (seenKeys.has(opts.dedupeKey)) return "dup"; seenKeys.add(opts.dedupeKey); }
        queue.push({ delay, name, args, key: opts?.dedupeKey }); return `job_${queue.length}`;
      },
    },
    realtime: { invalidate() {} },
    auth: { requireAuth: () => { const u = userScope.getStore()?.userId; if (!u) throw new Error("no session"); return { id: u }; }, getUserIdentity: () => { const u = userScope.getStore()?.userId; return u ? { id: u } : null; } },
    now: () => Date.now() + state.clock,
  };
  const plane = (db: any): any => ({ ...base, db });
  return {
    ...base, system, sessionDb, anonDb,
    /** 가짜 AI의 대본과 호출 기록. `ctx.ai`는 그 클라이언트다 */
    fake: ai,
    /** 로그인한 사람의 요청 */
    session: plane(sessionDb),
    /** 세션이 없는 요청(게스트, 예약 실행, cron): ctx.db는 0건이다 */
    anon: plane(anonDb),
  };
}

export async function makeEnv() {
  const pg = newPg();
  await applySchema(pg);
  const ctx = makeCtx(pg);
  let n = 0;
  const user = async (name: string, o: { email?: string; role?: "admin" | "member"; status?: string } = {}) => {
    const id = `u${++n}`;
    await ctx.system.insert(authSchema.user).values({ id, name, email: o.email ?? `${id}@example.test`, emailVerified: false, role: o.role ?? "member", status: o.status ?? "active", createdAt: new Date(), updatedAt: new Date() } as any);
    return id;
  };
  /** 사용자 세션 안에서 돈다. Drizzle 질의는 기다릴 때 실행되므로 끝까지 여기서 기다린다 */
  const asUser = <T,>(userId: string, fn: (sctx: any) => Promise<T>): Promise<T> => userScope.run({ userId }, async () => await fn(ctx.session));
  const actor = (userId: string) => asUser(userId, (c) => loadActor(c, userId, { origin: APP_URL }));
  const run = async <T = any,>(userId: string, name: string, input: any = {}): Promise<T> => {
    const a = await actor(userId);
    return asUser(userId, async (c) => (await runAction(c, a, name, input)).result as T);
  };
  const fail = async (userId: string, name: string, input: any = {}): Promise<string> => {
    try { await run(userId, name, input); } catch (e) { if (e instanceof AppError) return e.code; throw e; }
    throw new Error(`실패를 기대했지만 ${name}이 성공했습니다`);
  };
  /** 첫 가입자가 관리자가 된다 */
  const admin = async () => { const id = await user("관리자"); await run(id, "session_start"); return id; };
  const member = async (name = "사용자") => user(name);
  /** 예약된 작업을 차례로 돈다. 다른 이름의 예약은 `extra`가 처리한다 */
  const extra: Record<string, (args: any) => Promise<unknown>> = {};
  const drain = async (max = 200) => {
    let ran = 0;
    while (ctx.queue.length && ran < max) {
      const j = ctx.queue.shift()!;
      if (j.name === TICK) await runJobTick(ctx.anon, j.args);
      else if (extra[j.name]) await extra[j.name](j.args);
      ran++;
    }
    return ran;
  };
  return { pg, ctx, ai: ctx.fake, user, asUser, actor, run, fail, admin, member, drain, extra };
}
export type Env = Awaited<ReturnType<typeof makeEnv>>;

export type SeedDoc = { type?: "file" | "text" | "qa" | "web"; title: string; chunks: string[]; url?: string; questions?: string[]; enabled?: boolean; sourceEnabled?: boolean };
/** 수집을 거치지 않고 자료·문서·조각을 넣는다(검색과 답변 시험). 수집과 같은 색인 값(tsvSql, fakeEmbed)을 쓴다 */
export async function seedDoc(e: Env, agentId: number, d: SeedDoc) {
  const db = e.ctx.system;
  const [s] = await db.insert(core.sources).values({ agentId, type: d.type ?? "text", title: d.title, status: "ready", enabled: d.sourceEnabled ?? true }).returning({ id: core.sources.id });
  const [doc] = await db.insert(core.documents).values({ agentId, sourceId: s.id, title: d.title, url: d.url ?? null, status: "ready", enabled: d.enabled ?? true, qaKeys: (d.questions ?? []).map(qaKey), content: d.chunks.join("\n\n") }).returning({ id: core.documents.id });
  const chunkIds: number[] = [];
  for (const [ordinal, text] of d.chunks.entries()) {
    const [c] = await db.insert(core.chunks).values({ agentId, documentId: doc.id, ordinal, sectionRef: { path: [d.title, `부분 ${ordinal + 1}`], start: 0, end: text.length }, text, tsv: tsvSql(d.title, [], text), embedding: fakeEmbed(`${d.title}\n${text}`) }).returning({ id: core.chunks.id });
    chunkIds.push(c.id);
  }
  return { sourceId: s.id as number, documentId: doc.id as number, chunkIds };
}
