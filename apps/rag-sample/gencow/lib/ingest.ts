/**
 * gencow/lib/ingest.ts — 자료 읽기와 색인, HWPX 변환의 처리, 지운 에이전트의 정리.
 * DB는 부르는 쪽(lib/data/system.ts의 JobEnv)이 정한다.
 *
 * 지키는 것:
 *  - 한 문서의 조각은 한 트랜잭션으로 바꾼다. 다시 읽는 동안과 실패한 뒤에는 이전 조각이 남아 계속 답한다.
 *  - 모든 쓰기는 `withDoc`을 지난다: 임대(또는 convert_token) 확인 → 에이전트 → 자료 → 문서 순서로 잠근다.
 *    지운 에이전트·자료·문서에는 아무것도 쓰지 않는다. 에이전트 행의 잠금이 동시 수집이 글자 한도를 함께 넘지 못하게 한다.
 *  - 시도 횟수는 무거운 일을 시작하기 전에 올려 저장한다. AI 크레딧 부족은 시도로 세지 않고 작업을 멈춘다.
 *  - 로그와 실패 기록에는 코드만 남긴다. 자료 내용, 질문, 공급자의 메시지를 넣지 않는다.
 */
import { and, asc, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { agents, blocks, chunks, conversations, documents, ingestJobs, sources } from "../schema";
import {
  BATCH_CHUNKS, CHUNK_INSERT_BATCH, CLEANUP_BATCH, CLEANUP_BUDGET_MS, CONVERT_TIMEOUT_MS, INGEST_DOCS_PER_BATCH, INGEST_SWEEP_BATCH,
  LEASE_MS, MAX_DOC_ATTEMPTS, MAX_EXTRACT_CHARS, MAX_FILE_BYTES,
} from "../constants";
import { agentCharLimit } from "./char-limit";
import { chunkQa, chunkText, embedInput } from "./chunk";
import { conversionFailure, extOf, extractText, fromConversion, type ConvertedDocument, type Converted } from "./extract";
import { getAi, isCreditError } from "./ai";
import { JobError, LeaseLost, enqueueJob, registerJob, type BatchResult, type JobEnv, type JobRow, type Lease, type Scheduler } from "./jobs";
import { deleteConversations } from "./conversations";
import { setAiPaused } from "./quota";
import { tsvSql } from "./tsv";
import { charLength, isBlank, qaKey, rand, sha256Hex } from "./pure";
import { logError } from "./errors";
import type { VerifiedAgentId } from "./data/types";

export const CONVERT_WORKFLOW = "rag.convert";
/**
 * 변환을 시작할 표. 서버가 올리기와 "다시 읽기" 액션에서 `rag.convert`를 예약 작업으로 시작한다. 예약 작업에는 올린 사람이 없으므로
 * 변환은 앱의 `authorizeDocumentRead`(gencow/index.ts)가 승인한다. 표는 서버 안에서만 쓰고 화면에는 보내지 않는다.
 */
export type ConvertTicket = { documentId: number; token: string };
/** 변환 워크플로를 시작한다. 같은 표로 두 번 시작해도 한 번만 예약되고, 두 번 돌아도 먼저 끝난 것만 쓴다(runConvert의 표 확인) */
export const startConvert = (scheduler: Scheduler, t: ConvertTicket) =>
  scheduler.runAfter(0, CONVERT_WORKFLOW, { documentId: t.documentId, token: t.token }, { dedupeKey: `convert:${t.documentId}:${t.token}` });
export const converting = (now: Date) => ({ status: "converting", convertToken: rand(18), convertStartedAt: now, attempts: 1, errorCode: null });
const CONVERT_CORPUS = "rag-sample-convert";

type Doc = typeof documents.$inferSelect;
type Source = typeof sources.$inferSelect;
type Ref = { agentId: VerifiedAgentId; sourceId: number; docId: number };
/** 작업 실행기는 임대를, 변환 워크플로는 convert_token을 확인한다 */
type Guard = { lease?: (tx: any) => Promise<void>; token?: string };
const at = (env: JobEnv) => new Date(env.now());

/** 자료 하나의 수집 작업을 넣는다. 끝나지 않은 작업이 있으면 그 작업이 다시 본다. `db`는 팀 세션 또는 시스템 */
export const enqueueIngest = (db: any, scheduler: Scheduler, agentId: number, sourceId: number, now?: number) =>
  enqueueJob(db, scheduler, { agentId, kind: "ingest", dedupe: `ingest:${sourceId}`, sourceId }, now);

// ── 쓰기의 문 ────────────────────────────────────
/** 쓰기 트랜잭션 하나. 대상이 사라졌으면 null이고 아무것도 쓰지 않는다. 임대나 표가 맞지 않으면 LeaseLost */
async function withDoc<T>(env: JobEnv, ref: Ref, guard: Guard, fn: (tx: any, doc: Doc, source: Source) => Promise<T>): Promise<T | null> {
  return env.db.transaction(async (tx: any) => {
    await guard.lease?.(tx);
    // "no key update": 같은 에이전트의 수집끼리는 줄을 서고, 에이전트를 참조하는 다른 삽입(대화 등)은 막지 않는다
    const [agent] = await tx.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, ref.agentId)).for("no key update");
    if (!agent || agent.deletedAt) return null;
    const [source] = await tx.select().from(sources).where(and(eq(sources.id, ref.sourceId), eq(sources.agentId, ref.agentId))).for("no key update");
    if (!source) return null;
    const [doc] = await tx.select().from(documents).where(and(eq(documents.id, ref.docId), eq(documents.sourceId, ref.sourceId), eq(documents.agentId, ref.agentId))).for("update");
    if (!doc) return null;
    if (guard.token !== undefined && (doc.status !== "converting" || doc.convertToken !== guard.token)) throw new LeaseLost();
    return fn(tx, doc, source);
  }) as Promise<T | null>;
}

/**
 * 자료의 상태와 글자 수를 문서에서 다시 계산한다. 웹 자료는 다르다: 색인하지 않은 쪽(`skipped`)이 있는 것이 정상이고,
 * 수집 중이면 "읽는 중", 고르기를 기다리면 `review`다. "마지막으로 읽은 때"는 수집(lib/web/collect.ts)이 적는다.
 */
export async function refreshSource(tx: any, sourceId: number, now: Date) {
  const docs: { status: string; charCount: number; errorCode: string | null }[] = await tx.select({ status: documents.status, charCount: documents.charCount, errorCode: documents.errorCode })
    .from(documents).where(eq(documents.sourceId, sourceId)).orderBy(asc(documents.id));
  const open = docs.some((d) => d.status === "pending" || d.status === "converting");
  const failed = docs.filter((d) => d.status === "failed"), ready = docs.some((d) => d.status === "ready");
  const [src] = await tx.select({ type: sources.type, config: sources.config }).from(sources).where(eq(sources.id, sourceId));
  const web = src?.type === "web" ? (src.config as { collecting?: boolean; reviewed?: boolean; awaitingReview?: boolean }) : null;
  const done = failed.length ? (ready ? "partial" : "failed") : ready ? "ready" : web ? "review" : "failed";
  const status = web?.collecting || open ? "processing" : web && (web.awaitingReview || !web.reviewed) ? "review" : done;
  await tx.update(sources).set({
    status, charCount: docs.reduce((n, d) => n + d.charCount, 0),
    error: status === "failed" || status === "partial" ? failed[0]?.errorCode ?? "empty" : null,
    ...(!web && (status === "ready" || status === "partial") ? { lastSyncedAt: now } : {}),
  }).where(eq(sources.id, sourceId));
}

async function setDoc(tx: any, env: JobEnv, doc: Doc, set: Record<string, unknown>) {
  await tx.update(documents).set(set).where(eq(documents.id, doc.id));
  await refreshSource(tx, doc.sourceId, at(env));
}
/** 문서를 실패로 닫는다. 이전 조각은 건드리지 않는다 */
const failDoc = (env: JobEnv, ref: Ref, guard: Guard, code: string) =>
  withDoc(env, ref, guard, async (tx, doc) => { await setDoc(tx, env, doc, { status: "failed", errorCode: code, convertToken: null }); return true; });
/** 다시 해 볼 실패: 시도가 남았으면 pending, 다 썼으면 failed */
const retryOrFail = (env: JobEnv, ref: Ref, guard: Guard, code: string) =>
  withDoc(env, ref, guard, async (tx, doc) => { await setDoc(tx, env, doc, { status: doc.attempts >= MAX_DOC_ATTEMPTS ? "failed" : "pending", errorCode: code, convertToken: null }); return true; });
/** 크레딧 부족: 시도로 세지 않는다. 문서는 줄에 남기고, 자료에는 이유를 보인다(작업이 물러났다가 다시 한다) */
async function pauseForCredit(env: JobEnv, ref: Ref, guard: Guard) {
  await withDoc(env, ref, guard, async (tx, doc, source) => {
    await tx.update(documents).set({ status: "pending", attempts: Math.max(doc.attempts - 1, 0), errorCode: "credit", convertToken: null }).where(eq(documents.id, doc.id));
    await tx.update(sources).set({ status: "failed", error: "credit" }).where(eq(sources.id, source.id));
    return true;
  });
  await setAiPaused(env.db, "credit");
}

// ── 색인 ────────────────────────────────────────
export type IndexOutcome = "indexed" | "unchanged" | "empty" | "quota" | "stale";
const qaOf = (source: Source) => (source.type === "qa" ? { questions: (source.config.questions ?? []) as string[], answer: String(source.config.answer ?? "") } : null);

/** 다른 문서의 글자 수 합. 끈 자료도 센다(조각이 남아 있다) */
async function otherChars(db: any, agentId: number, docId: number): Promise<number> {
  const [row] = await db.select({ n: sql<number>`coalesce(sum(${documents.charCount}), 0)::int` }).from(documents).where(and(eq(documents.agentId, agentId), ne(documents.id, docId)));
  return Number(row?.n ?? 0);
}

/**
 * 문서의 읽은 글(content)을 조각내고 임베딩해 한 트랜잭션으로 바꾼다. `doc`과 `source`는 읽은 때의 값이고,
 * 그 사이 문서가 고쳐졌으면 아무것도 쓰지 않는다(stale).
 */
async function indexDocument(env: JobEnv, ref: Ref, doc: Doc, source: Source, guard: Guard): Promise<{ outcome: IndexOutcome; chunks: number }> {
  const content = doc.content ?? "", qa = qaOf(source), chars = charLength(content);
  const hash = await sha256Hex(JSON.stringify([doc.title, qa?.questions ?? null, content]));
  const same = (d: Doc) => d.title === doc.title && d.content === doc.content && d.updatedAt.getTime() === doc.updatedAt.getTime() && (guard.token !== undefined || d.status === "pending");
  const done = { status: "ready", errorCode: null, convertToken: null };

  // 내용 지문이 같고 이미 색인돼 있으면 조각을 다시 쓰지 않는다
  if (doc.contentHash === hash) {
    const kept: { n: number }[] = await env.db.select({ n: sql<number>`count(*)::int` }).from(chunks).where(eq(chunks.documentId, doc.id));
    if (Number(kept[0]?.n) > 0) {
      const ok = await withDoc(env, ref, guard, async (tx, locked) => { if (!same(locked)) return false; await setDoc(tx, env, locked, done); return true; });
      return { outcome: ok ? "unchanged" : "stale", chunks: 0 };
    }
  }
  const parts = qa ? chunkQa(qa.questions, qa.answer) : chunkText(content);
  if (isBlank(content) || !parts.length) { await failDoc(env, ref, guard, "empty"); return { outcome: "empty", chunks: 0 }; } // 빈 결과로 기존 색인을 덮어쓰지 않는다
  // 넘는 것이 분명하면 임베딩 비용을 쓰지 않는다. 최종 판정은 아래 트랜잭션이 한다
  if ((await otherChars(env.db, ref.agentId, doc.id)) + chars > (await agentCharLimit(env.db))) { await failDoc(env, ref, guard, "quota"); return { outcome: "quota", chunks: 0 }; }

  // Q&A의 조각은 질문으로 시작하므로 본문을 그대로 넣는다(질문이 임베딩 입력의 앞)
  const vectors = await getAi(env).embed(parts.map((c) => (qa ? c.text : embedInput(doc.title, c))), env.signal);
  if (vectors.length !== parts.length) throw new Error("embedding_count_mismatch");
  await setAiPaused(env.db, null); // AI 호출이 성공했다. 조각을 바꾼 뒤에는 실패할 수 있는 일을 두지 않는다

  const outcome = await withDoc<IndexOutcome>(env, ref, guard, async (tx, locked) => {
    if (!same(locked)) return "stale";
    if ((await otherChars(tx, ref.agentId, doc.id)) + chars > (await agentCharLimit(tx))) { await setDoc(tx, env, locked, { status: "failed", errorCode: "quota", convertToken: null }); return "quota"; }
    await tx.delete(chunks).where(eq(chunks.documentId, doc.id));
    for (let i = 0; i < parts.length; i += CHUNK_INSERT_BATCH) {
      await tx.insert(chunks).values(parts.slice(i, i + CHUNK_INSERT_BATCH).map((c, k) => ({
        documentId: doc.id, agentId: ref.agentId, ordinal: c.ordinal, sectionRef: c.sectionRef, text: c.text,
        tsv: tsvSql(doc.title, c.sectionRef.path, c.text), embedding: vectors[i + k],
      })));
    }
    // 질문 키는 조각과 함께 바꾼다. 다시 읽기가 실패하면 옛 조각과 옛 키가 함께 남는다
    const qaKeys = qa ? [...new Set(qa.questions.map(qaKey).filter(Boolean))] : [];
    await setDoc(tx, env, locked, { ...done, contentHash: hash, charCount: chars, qaKeys, updatedAt: at(env) });
    return "indexed";
  });
  return { outcome: outcome ?? "stale", chunks: outcome === "indexed" ? parts.length : 0 };
}

// ── 문서 하나 ────────────────────────────────────
type DocResult = { outcome: string; chunks: number };
const result = (outcome: string, n = 0): DocResult => ({ outcome, chunks: n });
/** 다시 해도 결과가 같은 추출 실패 */
const PERMANENT = new Set(["unreadable_pdf", "corrupt", "unsupported", "too_large", "empty"]);

/** 파일에서 글자를 뽑아 문서에 저장한다. 끝났거나 넘겼으면 DocResult, 색인으로 이어 가면 새 문서 행 */
async function readFile(env: JobEnv, ref: Ref, doc: Doc, source: Source, guard: Guard): Promise<DocResult | { doc: Doc; source: Source }> {
  if (!doc.storageKey) { await failDoc(env, ref, guard, "missing_file"); return result("failed"); }
  if (Number(source.config.sizeBytes ?? 0) > MAX_FILE_BYTES) { await failDoc(env, ref, guard, "too_large"); return result("failed"); }
  let file: { buffer?: Buffer } | null = null;
  try { file = await env.storage.get(doc.storageKey); } catch (e) { logError("ingest:storage", e, String(doc.id)); }
  if (!file?.buffer) { await retryOrFail(env, ref, guard, "missing_file"); return result("retry"); }
  const r = await extractText(String(source.config.filename ?? ""), new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength));
  if (r.status === "convert") {
    // 변환은 올리거나 "다시 읽기"를 누른 사람의 화면이 시작한다. 여기까지 온 문서는 표 없이 줄에 남은 것이라 다시 읽기를 기다린다
    await failDoc(env, ref, guard, "convert_start_failed"); return result("failed");
  }
  if (r.status !== "ok") {
    if (PERMANENT.has(r.reason)) { await failDoc(env, ref, guard, r.reason); return result("failed"); }
    await retryOrFail(env, ref, guard, r.reason); return result("retry");
  }
  const saved = await saveContent(env, ref, guard, r.text, { truncated: r.truncated });
  return saved ?? result("stale");
}

/** 뽑은 글을 먼저 저장한다. 색인이 실패해 다시 할 때 파일을 다시 읽거나 변환하지 않는다 */
const saveContent = (env: JobEnv, ref: Ref, guard: Guard, content: string, meta: { truncated?: boolean; removed?: number }) =>
  withDoc(env, ref, guard, async (tx, d, s) => {
    const [doc] = await tx.update(documents).set({ content }).where(eq(documents.id, d.id)).returning();
    const config = { ...s.config, ...(meta.truncated ? { truncated: true } : {}), ...(meta.removed ? { removedParts: meta.removed } : {}) };
    await tx.update(sources).set({ config }).where(eq(sources.id, s.id));
    return { doc: doc as Doc, source: { ...s, config } as Source };
  });

async function processDocument(env: JobEnv, ref: Ref, first: Doc, lease: Lease): Promise<DocResult> {
  const guard: Guard = { lease: lease.guard };
  if (first.attempts >= MAX_DOC_ATTEMPTS) { await failDoc(env, ref, guard, first.errorCode ?? "attempts_exhausted"); return result("failed"); }
  // 무거운 일을 시작하기 전에 시도 횟수를 올려 저장한다(메모리로 죽은 실행이 되풀이되지 않게)
  let cur = await withDoc(env, ref, guard, async (tx, d, source) => {
    if (d.status !== "pending") return null;
    const [doc] = await tx.update(documents).set({ attempts: d.attempts + 1 }).where(eq(documents.id, d.id)).returning();
    await tx.update(sources).set({ status: "processing", error: null }).where(eq(sources.id, source.id));
    return { doc: doc as Doc, source };
  });
  if (!cur) return result("stale");
  try {
    if (cur.doc.content === null) {
      const next = await readFile(env, ref, cur.doc, cur.source, guard);
      if ("outcome" in next) return next;
      cur = next;
    }
    const out = await indexDocument(env, ref, cur.doc, cur.source, guard);
    return result(out.outcome, out.chunks);
  } catch (e) {
    if (e instanceof LeaseLost) throw e;
    if (isCreditError(e)) { await pauseForCredit(env, ref, guard); throw new JobError("credit"); }
    logError("ingest:doc", e, String(ref.docId));
    await retryOrFail(env, ref, guard, "embed_failed");
    return result("retry");
  }
}

// ── 작업 처리기: ingest ──────────────────────────────
async function liveAgent(env: JobEnv, agentId: number) {
  const [a] = await env.db.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, agentId)).limit(1);
  return !!a && !a.deletedAt;
}

async function ingestBatch(env: JobEnv, job: JobRow, agentId: VerifiedAgentId, lease: Lease): Promise<BatchResult> {
  const sourceId = job.sourceId;
  if (!sourceId || !(await liveAgent(env, agentId))) return { done: true };
  const mine = and(eq(documents.agentId, agentId), eq(documents.sourceId, sourceId));
  const counts: Record<string, number> = {};
  let written = 0, seen = 0;
  while (written < BATCH_CHUNKS && seen < INGEST_DOCS_PER_BATCH) {
    if (env.signal?.aborted) break;
    const [doc]: Doc[] = await env.db.select().from(documents).where(and(mine, eq(documents.status, "pending"))).orderBy(asc(documents.attempts), asc(documents.id)).limit(1);
    if (!doc) {
      const waiting: Doc[] = await env.db.select().from(documents).where(and(mine, eq(documents.status, "converting")));
      if (!waiting.length) return { done: true, counts };
      // 변환 워크플로가 제시간에 돌아오지 않은 문서는 실패다. 남은 것은 기한까지 기다린다(워크플로가 끝나면 먼저 깨운다)
      let wait = Infinity;
      for (const d of waiting) {
        const left = (d.convertStartedAt?.getTime() ?? 0) + CONVERT_TIMEOUT_MS - env.now();
        if (left > 0) { wait = Math.min(wait, left); continue; }
        await withDoc(env, { agentId, sourceId, docId: d.id }, { lease: lease.guard }, async (tx, locked) => {
          if (locked.status === "converting" && locked.convertToken === d.convertToken) await setDoc(tx, env, locked, { status: "failed", errorCode: "convert_timeout", convertToken: null });
          return true;
        });
        counts.convert_timeout = (counts.convert_timeout ?? 0) + 1;
      }
      if (wait === Infinity) return { done: false, counts };
      return { done: false, counts, waitMs: wait + 1000 };
    }
    const r = await processDocument(env, { agentId, sourceId, docId: doc.id }, doc, lease);
    written += r.chunks; seen++;
    counts[r.outcome] = (counts[r.outcome] ?? 0) + 1; counts.chunks = (counts.chunks ?? 0) + r.chunks;
  }
  return { done: false, counts };
}
registerJob("ingest", ingestBatch);

// ── 문서 변환 워크플로가 부르는 것 ─────────────────────
/** 유료 변환(`paidFallback`, 외부 provider)은 켜지 않는다 */
export type ConvertFn = (input: { storageId: string; filename: string; mimeType: string; corpus: string; visibility: "shared"; provider: "auto" }) => Promise<ConvertedDocument>;
export type ConvertOutcome = { outcome: string; chunks: number };
/**
 * 문서 한 건을 변환해 색인한다. `mimeType`은 항상 application/octet-stream이다(다른 표기는 거절된 기록이 있다).
 * 문서의 convert_token이 넘겨받은 표와 같을 때만 쓴다. 늦게 온 실행이나 두 번 시작된 실행은 아무것도 쓰지 않는다.
 * `visibility`는 "shared"다("private"는 쓸 수 있는 변환기가 적다). 이 값은 플랫폼 변환의 범위이고, 파일을 공개하는 것이 아니다.
 * 일시 오류는 이 실행 안에서 MAX_DOC_ATTEMPTS번까지 다시 해 본다. 그래도 안 되면 실패로 닫고 "다시 읽기"를 기다린다.
 * `agentId`는 부르는 쪽(lib/data/system.ts)이 문서 행에서 읽은 값이다.
 */
export async function runConvert(env: JobEnv, agentId: VerifiedAgentId, input: { documentId: number; token: string }, convert: ConvertFn): Promise<ConvertOutcome> {
  const stale = { outcome: "stale", chunks: 0 };
  const [doc]: Doc[] = await env.db.select().from(documents).where(and(eq(documents.id, input.documentId), eq(documents.agentId, agentId))).limit(1);
  if (!doc || doc.status !== "converting" || !doc.convertToken || doc.convertToken !== input.token || !doc.storageKey || !(await liveAgent(env, agentId))) return stale;
  const [source]: Source[] = await env.db.select().from(sources).where(and(eq(sources.id, doc.sourceId), eq(sources.agentId, agentId))).limit(1);
  if (!source) return stale;
  const ref: Ref = { agentId, sourceId: doc.sourceId, docId: doc.id }, guard: Guard = { token: input.token };
  /** 수집 작업을 깨운다: 남은 일을 하거나 작업을 끝낸다 */
  const wake = () => enqueueIngest(env.db, env.scheduler, agentId, doc.sourceId, env.now());
  try {
    const filename = String(source.config.filename ?? "document.hwpx"), ext = extOf(filename);
    let read: Converted | undefined;
    for (let tried = 1; !read; tried++) try {
      read = fromConversion(ext, await convert({ storageId: doc.storageKey, filename, mimeType: "application/octet-stream", corpus: CONVERT_CORPUS, visibility: "shared", provider: "auto" }));
    } catch (e) {
      // 워크플로 실행기의 멈춤·중단 신호는 실패가 아니다
      const name = String((e as Error)?.name ?? "");
      if (name.startsWith("Workflow") || name.includes("Abort")) throw e;
      // 플랫폼의 오류 코드만 남긴다(예: DOCUMENT_UNSUPPORTED_TYPE). 메시지는 남기지 않는다
      const code = [(e as any)?.code, (e as any)?.cause?.code, /\b(DOCUMENT_[A-Z_]{3,50})\b/.exec(String((e as Error)?.message ?? ""))?.[1], name].find((c) => typeof c === "string" && /^[A-Za-z_]{3,60}$/.test(c) && c !== "Error");
      console.warn("[convert] 변환 실패:", code ?? "unknown");
      const permanent = conversionFailure(ext, e);
      if (permanent) { await failDoc(env, ref, guard, permanent); await wake(); return { outcome: permanent, chunks: 0 }; }
      if (tried < MAX_DOC_ATTEMPTS) continue;
      await failDoc(env, ref, guard, "convert_failed");
      await wake();
      return { outcome: "convert_failed", chunks: 0 };
    }
    if (read.status !== "ok") { await failDoc(env, ref, guard, read.reason); await wake(); return { outcome: read.reason, chunks: 0 }; } // 변환이 오류 없이 빈 글을 줄 수 있다
    const saved = await saveContent(env, ref, guard, read.text.slice(0, MAX_EXTRACT_CHARS), { truncated: read.text.length > MAX_EXTRACT_CHARS, removed: read.removed });
    if (!saved) return stale;
    try {
      const out = await indexDocument(env, ref, saved.doc, saved.source, guard);
      await wake();
      return { outcome: out.outcome, chunks: out.chunks };
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (isCreditError(e)) { await pauseForCredit(env, ref, guard); await wake(); return { outcome: "credit", chunks: 0 }; }
      logError("convert:index", e, String(doc.id));
      await retryOrFail(env, ref, guard, "embed_failed"); await wake();
      return { outcome: "retry", chunks: 0 };
    }
  } catch (e) {
    if (e instanceof LeaseLost) return stale;
    throw e;
  }
}

// ── 안전망 ──────────────────────────────────────
/**
 * 15분 cron이 작업 사슬을 다시 시작하기 전에 부른다.
 *  - 읽는 중인데 열린 작업이 없는 자료: 작업이 마지막 변경 뒤에 실패로 끝났으면 자료를 실패로 닫아 다시 읽을 수 있게 하고, 아니면(넣기가 빠짐) 작업을 넣는다
 *  - 지운 에이전트에 자료나 대화가 남았는데 열린 정리 작업이 없으면 넣는다
 */
export async function sweepSources(env: JobEnv): Promise<{ closed: number; queued: number; cleanups: number }> {
  const out = { closed: 0, queued: 0, cleanups: 0 };
  const stuck: Source[] = await env.db.select().from(sources).where(and(
    inArray(sources.status, ["queued", "processing"]), lt(sources.updatedAt, new Date(env.now() - LEASE_MS)),
    sql`not exists (select 1 from ingest_jobs j where j.source_id = ${sources.id} and j.kind = 'ingest' and j.state in ('queued','running'))`,
    sql`exists (select 1 from documents d where d.source_id = ${sources.id} and d.status in ('pending','converting'))`,
    sql`exists (select 1 from agents a where a.id = ${sources.agentId} and a.deleted_at is null)`,
  )).orderBy(asc(sources.id)).limit(INGEST_SWEEP_BATCH);
  for (const s of stuck) {
    const [last] = await env.db.select().from(ingestJobs).where(and(eq(ingestJobs.sourceId, s.id), eq(ingestJobs.agentId, s.agentId), eq(ingestJobs.kind, "ingest"))).orderBy(desc(ingestJobs.id)).limit(1);
    if (last?.state === "failed" && last.finishedAt && last.finishedAt >= s.updatedAt) {
      await env.db.transaction(async (tx: any) => {
        await tx.update(documents).set({ status: "failed", errorCode: sql`coalesce(${documents.errorCode}, 'job_failed')`, convertToken: null })
          .where(and(eq(documents.sourceId, s.id), inArray(documents.status, ["pending", "converting"])));
        await refreshSource(tx, s.id, at(env));
      });
      out.closed++;
    } else { await enqueueIngest(env.db, env.scheduler, s.agentId, s.id, env.now()); out.queued++; }
  }
  const gone: { id: number }[] = await env.db.select({ id: agents.id }).from(agents).where(and(
    isNotNull(agents.deletedAt),
    sql`(exists (select 1 from sources s where s.agent_id = ${agents.id}) or exists (select 1 from conversations c where c.agent_id = ${agents.id}))`,
    sql`not exists (select 1 from ingest_jobs j where j.agent_id = ${agents.id} and j.kind = 'agent_cleanup' and j.state in ('queued','running'))`,
  )).limit(INGEST_SWEEP_BATCH);
  for (const a of gone) { await enqueueJob(env.db, env.scheduler, { agentId: a.id, kind: "agent_cleanup", dedupe: `agent_cleanup:${a.id}` }, env.now()); out.cleanups++; }
  return out;
}

// ── 작업 처리기: agent_cleanup ────────────────────────
/**
 * 지운 에이전트의 데이터를 묶음으로 지운다: 조각, 저장한 파일과 문서, 자료, 대화, 차단.
 * agents 행(이름)과 usage_daily는 남긴다. 지우지 않은 에이전트에는 아무것도 하지 않는다.
 */
async function agentCleanupBatch(env: JobEnv, _job: JobRow, agentId: VerifiedAgentId, lease: Lease): Promise<BatchResult> {
  const [agent] = await env.db.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent?.deletedAt) return { done: true };
  const guarded = (fn: (tx: any) => Promise<unknown>) => env.db.transaction(async (tx: any) => { await lease.guard(tx); await fn(tx); });
  const nextIds = async (table: any): Promise<number[]> => (await env.db.select({ id: table.id }).from(table).where(eq(table.agentId, agentId)).orderBy(asc(table.id)).limit(CLEANUP_BATCH)).map((r: any) => r.id as number);
  const remove = (table: any, ids: number[]) => guarded((tx) => tx.delete(table).where(and(eq(table.agentId, agentId), inArray(table.id, ids))));
  const plain = (table: any) => async (ids: number[]) => { await remove(table, ids); };
  const steps: [string, any, (ids: number[]) => Promise<void>][] = [
    ["chunks", chunks, plain(chunks)],
    ["documents", documents, async (ids) => {
      const files: { key: string | null }[] = await env.db.select({ key: documents.storageKey }).from(documents).where(and(eq(documents.agentId, agentId), inArray(documents.id, ids)));
      await deleteFiles(env.storage, files.map((f) => f.key));
      await remove(documents, ids);
    }],
    ["sources", sources, plain(sources)],
    ["conversations", conversations, async (ids) => { await guarded((tx) => deleteConversations(tx, agentId, ids)); }],
    ["blocks", blocks, plain(blocks)],
  ];
  const counts: Record<string, number> = {};
  const until = env.now() + CLEANUP_BUDGET_MS;
  for (const [name, table, step] of steps) {
    for (;;) {
      if (env.signal?.aborted || env.now() >= until) return { done: false, counts };
      const ids = await nextIds(table);
      if (!ids.length) break;
      await step(ids);
      counts[name] = (counts[name] ?? 0) + ids.length;
    }
  }
  return { done: true, counts };
}
registerJob("agent_cleanup", agentCleanupBatch);

/** 저장한 원본 파일을 지운다. 이미 없는 파일은 넘어간다 */
export async function deleteFiles(storage: any, keys: (string | null)[]) {
  for (const key of keys) {
    if (!key) continue;
    try { await storage.delete(key); } catch (e) { logError("storage:delete", e); }
  }
}
