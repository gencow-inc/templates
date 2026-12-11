/**
 * gencow/actions/sources.ts — 자료: 파일, 글, Q&A. 파일 올리기는 uploads.ts가 `uploadFileSource`를 부른다. 웹 자료만의 액션은 web-sources.ts다.
 * 저장하면 `queued`가 되고 수집 작업(lib/ingest.ts)이 읽는다. 삭제와 끄기는 같은 트랜잭션에서 검색 대상에서 빠진다.
 */
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { agents, chunks, documents, sources } from "../schema";
import { agentCharLimit } from "../lib/char-limit";
import { BULK_MAX, FILE_NAME_MAX, LIST_PAGE, MAX_AGENT_SOURCES, MAX_EXTRACT_CHARS, MAX_FILE_BYTES, QA_MAX_QUESTIONS, QA_QUESTION_MAX, TITLE_MAX } from "../constants";
import { AppError, invalid, notFound } from "../lib/errors";
import { audit } from "../lib/audit";
import { charLength, cleanFileName, cleanName, isBlank, iso, sha256Bytes, toCsv } from "../lib/pure";
import { qaContent } from "../lib/chunk";
import { cleanExtracted, extOf, isSupported, needsConvert } from "../lib/extract";
import { converting, deleteFiles, enqueueIngest, type ConvertTicket } from "../lib/ingest";
import { enqueueWeb, retryWeb, WEB_ERROR_TEXT, type WebConfig } from "../lib/web/collect";
import { teamAgent } from "../lib/data/team";
import type { VerifiedAgentId } from "../lib/data/types";
import { auditActor, type Actor, type Ctx } from "../lib/types";
import { knowledgeSummary, learningStatus } from "./agents";
import { S, defineAction } from "./lib";

const TYPES = ["file", "text", "qa", "web"] as const;
const STATUSES = ["queued", "processing", "review", "ready", "partial", "failed"] as const;
const SORTS = ["updated", "title", "size"] as const;
const BUSY = ["queued", "processing"];
type Source = typeof sources.$inferSelect;
const nowOf = (ctx: Ctx) => (typeof ctx.now === "function" ? (ctx.now() as number) : Date.now());

/** 파일에서 빠진 것을 화면이 알리게 한다: 글자 상한에서 잘렸으면 읽은 상한, 변환기가 머리글·바닥글 등으로 보고 뺀 수 */
const missingOf = (s: { config: Record<string, unknown> }) => ({
  ...(s.config.truncated ? { truncatedAt: MAX_EXTRACT_CHARS } : {}),
  ...(s.config.removedParts ? { removedParts: s.config.removedParts as number } : {}),
});

/** 자료 줄에 보이는 실패 이유. 키는 `sources.error`, `documents.errorCode` */
export const SOURCE_ERROR_TEXT: Record<string, string> = {
  unreadable_pdf: "글자를 읽지 못했습니다. 스캔한 문서일 수 있습니다",
  empty: "읽을 글이 없습니다",
  corrupt: "파일을 읽지 못했습니다. 파일이 손상됐거나 암호가 걸려 있을 수 있습니다",
  unsupported: "지원하지 않는 형식입니다",
  too_large: "파일이 너무 큽니다",
  missing_file: "올린 파일을 찾을 수 없습니다. 지우고 다시 올려 주세요",
  convert_start_failed: "문서 변환을 시작하지 못했습니다",
  convert_failed: "문서 변환에 실패했습니다",
  convert_empty: "문서를 변환했지만 읽을 글이 없습니다",
  convert_timeout: "문서 변환이 제시간에 끝나지 않았습니다",
  quota: "이 에이전트의 자료 한도를 넘습니다",
  credit: "AI 크레딧이 없어 읽기를 멈췄습니다",
  embed_failed: "색인하지 못했습니다. 잠시 뒤 다시 읽어 주세요",
  attempts_exhausted: "여러 번 시도했지만 읽지 못했습니다",
  job_failed: "읽는 중에 문제가 생겼습니다. 다시 읽어 주세요",
  ...WEB_ERROR_TEXT,
};
const errorText = (code: string | null) => (code ? SOURCE_ERROR_TEXT[code] ?? "읽지 못했습니다. 다시 읽어 주세요" : null);

// ── 한도 ─────────────────────────────
async function usageOf(db: any, agentId: number) {
  const [row] = await db.select({ n: count(), chars: sql<number>`coalesce(sum(${sources.charCount}), 0)::int` }).from(sources).where(eq(sources.agentId, agentId));
  return { sourceCount: Number(row?.n ?? 0), charTotal: Number(row?.chars ?? 0) };
}
const limits = async (db: any) => ({ chars: await agentCharLimit(db), sources: MAX_AGENT_SOURCES });
export async function assertRoom(db: any, agentId: number) {
  const u = await usageOf(db, agentId), l = await limits(db);
  if (u.sourceCount >= l.sources || u.charTotal >= l.chars) throw new AppError("QUOTA_EXCEEDED", undefined, { ...u, limits: l });
}

// ── 만들기와 고치기 ──────────────────────────────────
type NewSource = { type: "file" | "text" | "qa"; title: string; config: Record<string, unknown>; content?: string; storageKey?: string; mimeType?: string };

async function createSource(ctx: Ctx, actor: Actor, agentId: VerifiedAgentId, v: NewSource, check?: (tx: any) => Promise<void>): Promise<{ sourceId: number; convert?: ConvertTicket }> {
  const at = nowOf(ctx), now = new Date(at);
  const mark = v.type === "file" && needsConvert(String(v.config.filename ?? "")) ? converting(now) : null;
  const made: { sourceId: number; documentId: number } = await ctx.db.transaction(async (tx: any) => {
    // 에이전트 행을 잠가 동시 만들기가 자료 수 상한을 함께 넘지 못하게 한다
    const [agent] = await tx.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, agentId)).for("no key update");
    if (!agent || agent.deletedAt) throw notFound();
    await check?.(tx);
    await assertRoom(tx, agentId);
    const [s] = await tx.insert(sources).values({ agentId, type: v.type, title: v.title, config: v.config, createdBy: actor.userId, createdAt: now, updatedAt: now }).returning({ id: sources.id });
    const [d] = await tx.insert(documents).values({ sourceId: s.id, agentId, title: v.title, content: v.content ?? null, storageKey: v.storageKey ?? null, mimeType: v.mimeType ?? null, createdAt: now, updatedAt: now, ...(mark ?? {}) }).returning({ id: documents.id });
    return { sourceId: s.id, documentId: d.id };
  });
  // 변환하는 문서에도 작업을 넣는다. 작업은 변환이 제시간에 끝나는지 지켜본다
  await enqueueIngest(ctx.db, ctx.scheduler, agentId, made.sourceId, at);
  return { sourceId: made.sourceId, ...(mark ? { convert: { documentId: made.documentId, token: mark.convertToken } } : {}) };
}

/** 응답을 잃어 시작하지 못했을 수 있는 변환의 표. 두 번 시작돼도 먼저 끝난 것만 쓴다 */
async function openTicket(db: any, sourceId: number): Promise<{ convert?: ConvertTicket }> {
  const [d] = await db.select({ id: documents.id, token: documents.convertToken }).from(documents).where(and(eq(documents.sourceId, sourceId), eq(documents.status, "converting"))).limit(1);
  return d?.token ? { convert: { documentId: d.id, token: d.token } } : {};
}

/** 글을 아직 얻지 못한 파일의 문서 */
async function unreadFile(db: any, agentId: VerifiedAgentId, sourceId: number): Promise<{ id: number; storageKey: string | null; mimeType: string | null } | null> {
  const [d] = await db.select({ id: documents.id, storageKey: documents.storageKey, mimeType: documents.mimeType }).from(documents).where(and(eq(documents.sourceId, sourceId), eq(documents.agentId, agentId), isNull(documents.content))).limit(1);
  return d ?? null;
}

/**
 * 변환하지 못한 문서의 "다시 읽기". 플랫폼은 파일을 올린 사람에게만 변환을 허락하므로, 누른 사람의 이름으로 파일을 다시 저장하고 새 표를 준다.
 * 변환할 문서가 아니면 null이고, 부르는 쪽이 색인만 다시 한다.
 */
async function retryConvert(ctx: Ctx, agentId: VerifiedAgentId, sourceId: number, at: number): Promise<ConvertTicket | null> {
  const [s] = await ctx.db.select({ type: sources.type, config: sources.config, status: sources.status }).from(sources).where(and(eq(sources.id, sourceId), eq(sources.agentId, agentId))).limit(1);
  const filename = String(s?.config?.filename ?? "");
  if (s?.type !== "file" || !needsConvert(filename)) return null;
  notBusy(s);
  const old = await unreadFile(ctx.db, agentId, sourceId);
  if (!old) return null;
  const file = old.storageKey ? await ctx.storage.get(old.storageKey).catch(() => null) : null;
  if (!file?.buffer) throw invalid(`${SOURCE_ERROR_TEXT.missing_file}.`);
  const storageKey: string = await ctx.storage.storeBuffer(Buffer.from(file.buffer), filename, old.mimeType ?? "application/octet-stream");
  const now = new Date(at), mark = converting(now);
  try {
    await ctx.db.transaction(async (tx: any) => {
      notBusy(await lockSource(tx, agentId, sourceId));
      await tx.update(documents).set({ ...mark, storageKey, updatedAt: now }).where(and(eq(documents.id, old.id), eq(documents.agentId, agentId)));
      await tx.update(sources).set({ status: "queued", error: null, updatedAt: now }).where(eq(sources.id, sourceId));
    });
  } catch (e) { await deleteFiles(ctx.storage, [storageKey]); throw e; }
  await deleteFiles(ctx.storage, [old.storageKey!]);
  return { documentId: old.id, token: mark.convertToken };
}

/** 이 에이전트의 자료 한 줄을 잠근다 */
export async function lockSource(tx: any, agentId: VerifiedAgentId, sourceId: number): Promise<Source> {
  const [s] = await tx.select().from(sources).where(and(eq(sources.id, sourceId), eq(sources.agentId, agentId))).for("no key update");
  if (!s) throw notFound();
  return s;
}
const notBusy = (s: Pick<Source, "status">) => { if (BUSY.includes(s.status)) throw new AppError("SOURCE_BUSY"); };
const requeued = (now: Date) => ({ status: "pending", attempts: 0, errorCode: null, convertToken: null, updatedAt: now });

/** 글·Q&A 고치기. 새 조각이 준비될 때까지 옛 조각이 답한다 */
async function updateSource(ctx: Ctx, agentId: VerifiedAgentId, sourceId: number, v: NewSource) {
  const at = nowOf(ctx), now = new Date(at);
  await ctx.db.transaction(async (tx: any) => {
    const s = await lockSource(tx, agentId, sourceId);
    if (s.type !== v.type) throw notFound();
    notBusy(s);
    await tx.update(sources).set({ title: v.title, config: v.config, status: "queued", error: null, updatedAt: now }).where(eq(sources.id, s.id));
    await tx.update(documents).set({ ...requeued(now), title: v.title, content: v.content }).where(and(eq(documents.sourceId, s.id), eq(documents.agentId, agentId)));
  });
  await enqueueIngest(ctx.db, ctx.scheduler, agentId, sourceId, at);
}

function sourceTitle(raw: string): string {
  const t = cleanName(raw);
  if (!t) throw invalid("제목을 입력하세요.");
  if (charLength(t) > TITLE_MAX) throw invalid(`제목은 ${TITLE_MAX}자까지입니다.`);
  return t;
}
function longText(raw: string, label: string): string {
  const s = cleanExtracted(raw);
  if (isBlank(s)) throw invalid(`${label}을 입력하세요.`);
  if (s.length > MAX_EXTRACT_CHARS) throw invalid(`${label}은 ${MAX_EXTRACT_CHARS.toLocaleString("ko-KR")}자까지입니다.`);
  return s;
}

/** Q&A 저장. "답 고치기"(K)도 부른다. `agentId`는 부르는 쪽이 `teamAgent`로 확인한 값이다 */
export async function saveQaSource(ctx: Ctx, actor: Actor, agentId: VerifiedAgentId, input: { sourceId?: number; title: string; questions: string[]; answer: string }): Promise<{ sourceId: number }> {
  const title = sourceTitle(input.title);
  const questions = [...new Set((input.questions ?? []).map((q) => cleanName(cleanExtracted(String(q)))).filter((q) => !isBlank(q)))];
  if (!questions.length) throw invalid("질문을 하나 이상 입력하세요.");
  if (questions.length > QA_MAX_QUESTIONS) throw invalid(`질문은 ${QA_MAX_QUESTIONS}개까지입니다.`);
  if (questions.some((q) => charLength(q) > QA_QUESTION_MAX)) throw invalid(`질문 하나는 ${QA_QUESTION_MAX}자까지입니다.`);
  const answer = longText(String(input.answer ?? ""), "답").trim();
  const content = qaContent(questions, answer);
  if (content.length > MAX_EXTRACT_CHARS) throw invalid(`질문과 답은 합해 ${MAX_EXTRACT_CHARS.toLocaleString("ko-KR")}자까지입니다.`);
  const v: NewSource = { type: "qa", title, config: { questions, answer }, content };
  if (input.sourceId === undefined) return { sourceId: (await createSource(ctx, actor, agentId, v)).sourceId };
  await updateSource(ctx, agentId, input.sourceId, v);
  return { sourceId: input.sourceId };
}

// ── 파일 올리기 ──────────────────────────────────
/** 긴 파일 이름은 확장자를 남기고 줄인다 */
function uploadName(raw: string): string {
  const name = cleanFileName(raw);
  if (charLength(name) <= FILE_NAME_MAX) return name;
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
  return [...name].slice(0, FILE_NAME_MAX - ext.length).join("") + ext;
}

/**
 * 이 에이전트에 같은 파일이 이미 있는가. 내용의 SHA-256으로 본다. 해시를 저장하기 전에 올린 파일은 이름과 크기로 본다.
 * 읽지 못한(`failed`) 자료는 세지 않는다. 다시 올려 고칠 수 있어야 한다
 */
async function sameFile(db: any, agentId: VerifiedAgentId, hash: string, filename: string, size: number): Promise<{ id: number; title: string } | null> {
  const c = sources.config;
  const [row] = await db.select({ id: sources.id, title: sources.title }).from(sources).where(and(
    eq(sources.agentId, agentId), eq(sources.type, "file"), sql`${sources.status} <> 'failed'`,
    or(sql`${c}->>'sha256' = ${hash}`, sql`(${c}->>'sha256') is null and ${c}->>'filename' = ${filename} and ${c}->>'sizeBytes' = ${String(size)}`),
  )).orderBy(asc(sources.id)).limit(1);
  return row ?? null;
}
class SameFile { constructor(readonly found: { id: number; title: string }) {} }

/** 판정, 형식·크기·한도 검사를 지난 파일만 비공개 저장소에 둔다. 원본은 방문자에게 내려 주지 않는다 */
/** 화면이 파일마다 정해 다시 보내도 같은 값. 응답을 받지 못해 다시 올려도 자료가 둘이 되지 않게 한다 */
const UPLOAD_KEY = /^[A-Za-z0-9_-]{8,64}$/;
export type UploadResult = { sourceId: number; status: "queued"; reused?: boolean; convert?: ConvertTicket } | { sourceId: number; status: "duplicate"; title: string };
export async function uploadFileSource(ctx: Ctx, actor: Actor, agentId: unknown, file: Blob & { name?: string }, uploadKey?: unknown): Promise<UploadResult> {
  const { id } = await teamAgent(ctx, actor, agentId, "source.write");
  const key = typeof uploadKey === "string" && UPLOAD_KEY.test(uploadKey) ? uploadKey : null;
  if (uploadKey !== undefined && uploadKey !== null && !key) throw invalid("올리기 번호가 올바르지 않습니다.");
  if (key) { // 앞선 요청이 저장까지 하고 응답만 잃었다
    const [done] = await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.agentId, id), eq(sources.type, "file"), sql`${sources.config}->>'uploadKey' = ${key}`)).limit(1);
    if (done) return { sourceId: done.id, status: "queued", reused: true, ...(await openTicket(ctx.db, done.id)) };
  }
  const filename = uploadName(String(file?.name ?? "")), size = Number(file?.size ?? 0);
  if (!filename || !isSupported(filename)) throw new AppError("FILE_TYPE_UNSUPPORTED");
  const tooLarge = () => new AppError("FILE_TOO_LARGE", undefined, { maxBytes: MAX_FILE_BYTES });
  if (size > MAX_FILE_BYTES) throw tooLarge();
  if (size === 0) throw new AppError("FILE_EMPTY");
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.byteLength > MAX_FILE_BYTES) throw tooLarge();
  if (!buf.byteLength) throw new AppError("FILE_EMPTY");
  // 같은 파일은 한도보다 먼저 본다. 폴더를 통째로 다시 올려도 이미 있는 파일은 "이미 있음"으로 끝난다
  const hash = await sha256Bytes(buf);
  const dup = (f: { id: number; title: string }) => ({ sourceId: f.id, status: "duplicate" as const, title: f.title });
  const before = await sameFile(ctx.db, id, hash, filename, buf.byteLength);
  if (before) return dup(before);
  await assertRoom(ctx.db, id);
  const mimeType = file.type || "application/octet-stream";
  const storageKey: string = await ctx.storage.storeBuffer(buf, filename, mimeType);
  const base = filename.replace(/\.[A-Za-z0-9]{1,8}$/, "").trim() || filename;
  try {
    const made = await createSource(ctx, actor, id, { type: "file", title: [...base].slice(0, TITLE_MAX).join(""), config: { filename, sizeBytes: buf.byteLength, ext: extOf(filename), sha256: hash, ...(key ? { uploadKey: key } : {}) }, storageKey, mimeType }, async (tx) => {
      // 같은 파일을 동시에 올린 다른 요청이 먼저 넣었는지 잠금 안에서 다시 본다
      const raced = await sameFile(tx, id, hash, filename, buf.byteLength);
      if (raced) throw new SameFile(raced);
    });
    return { ...made, status: "queued" };
  } catch (e) {
    // 행을 만들지 못했으면 파일을 남기지 않는다. 행이 생긴 뒤의 실패(작업 넣기)는 안전망이 이어 한다
    const kept = await ctx.db.select({ id: documents.id }).from(documents).where(and(eq(documents.agentId, id), eq(documents.storageKey, storageKey))).limit(1);
    if (!kept.length) await deleteFiles(ctx.storage, [storageKey]);
    if (e instanceof SameFile) return dup(e.found);
    throw e;
  }
}

// ── 보기 ────────────────────────────────────────
/** 웹 자료의 쪽 수: 색인하(려)는 쪽, 찾은 쪽, 못 읽은 쪽, 뺀 쪽. 적용하기 전의 새 줄은 세지 않는다 */
type PageCounts = { pages: number; found: number; failed: number; excluded: number };
async function webCounts(db: any, ids: number[]): Promise<Map<number, PageCounts>> {
  const out = new Map<number, PageCounts>();
  if (!ids.length) return out;
  const rows = await db.select({
    sourceId: documents.sourceId, found: count(),
    pages: sql<number>`count(*) filter (where ${documents.fetchState} <> 'excluded' and ${documents.fetchMeta}->>'selected' = 'true')::int`,
    failed: sql<number>`count(*) filter (where ${documents.fetchState} not in ('ok','partial','excluded'))::int`,
    excluded: sql<number>`count(*) filter (where ${documents.fetchState} = 'excluded')::int`,
  }).from(documents).where(and(inArray(documents.sourceId, ids), sql`coalesce(${documents.fetchMeta}->>'fresh', '') <> 'true'`)).groupBy(documents.sourceId);
  for (const r of rows) out.set(r.sourceId, { pages: Number(r.pages), found: Number(r.found), failed: Number(r.failed), excluded: Number(r.excluded) });
  return out;
}
function detailOf(s: Source, web?: PageCounts) {
  if (s.type === "file") return { filename: s.config.filename as string, sizeBytes: s.config.sizeBytes as number, ...(s.config.pages ? { pages: s.config.pages as number } : {}), ...missingOf(s) };
  if (s.type === "qa") return { questions: ((s.config.questions ?? []) as string[]).length };
  if (s.type === "web") {
    const c = s.config as WebConfig;
    return {
      url: c.url, mode: c.mode, ...(web ?? { pages: 0, found: 0, failed: 0, excluded: 0 }),
      collecting: !!c.collecting, read: c.progress?.read ?? 0, capped: !!c.progress?.capped, needsConfirm: !!c.confirm,
    };
  }
  return {};
}
const idList = (ids: number[]) => sql.join(ids.map((x) => sql`${x}`), sql`, `);

defineAction({
  name: "source_list", kind: "read", verb: "agent.read",
  input: S.obj({ agentId: S.int(), q: S.str({ maxLength: TITLE_MAX }), type: S.enm(TYPES), status: S.enm(STATUSES), sort: S.enm(SORTS), page: S.int({ minimum: 1, maximum: 100_000 }) }, ["agentId"]),
  async handler(ctx, actor, i: { agentId: number; q?: string; type?: (typeof TYPES)[number]; status?: (typeof STATUSES)[number]; sort?: (typeof SORTS)[number]; page?: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    const q = cleanName(i.q ?? ""), page = i.page ?? 1;
    // "읽기 중"은 줄에 선 것과 읽는 것을 함께 본다
    const statuses = i.status ? (BUSY.includes(i.status) ? BUSY : [i.status]) : null;
    const where = and(
      eq(sources.agentId, id),
      q ? ilike(sources.title, `%${q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
      i.type ? eq(sources.type, i.type) : undefined,
      statuses ? inArray(sources.status, statuses) : undefined,
    );
    const order = i.sort === "title" ? [asc(sources.title), asc(sources.id)] : i.sort === "size" ? [desc(sources.charCount), desc(sources.id)] : [desc(sources.updatedAt), desc(sources.id)];
    const rows: Source[] = await ctx.db.select().from(sources).where(where).orderBy(...order).limit(LIST_PAGE).offset((page - 1) * LIST_PAGE);
    const [{ n: total }] = await ctx.db.select({ n: count() }).from(sources).where(where);

    const ids = rows.map((r) => r.id);
    const old = new Set<number>(), web = await webCounts(ctx.db, rows.filter((r) => r.type === "web").map((r) => r.id));
    if (ids.length) {
      const res = await ctx.db.execute(sql`select distinct d.source_id as id from ${documents} d where d.source_id in (${idList(ids)}) and d.enabled and exists (select 1 from ${chunks} c where c.document_id = d.id)`);
      for (const r of ((res as any).rows ?? res) as { id: number }[]) old.add(Number(r.id));
    }
    const counts = { file: 0, text: 0, qa: 0, web: 0 } as Record<string, number>;
    for (const r of await ctx.db.select({ type: sources.type, n: count() }).from(sources).where(eq(sources.agentId, id)).groupBy(sources.type)) counts[r.type] = Number(r.n);
    const [busy] = await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.agentId, id), inArray(sources.status, BUSY))).limit(1);
    const usage = await usageOf(ctx.db, id);
    return {
      items: rows.map((s) => ({
        id: s.id, type: s.type, title: s.title, status: s.status, enabled: s.enabled, charCount: s.charCount, error: s.error, errorText: errorText(s.error),
        lastSyncedAt: iso(s.lastSyncedAt), updatedAt: iso(s.updatedAt), detail: detailOf(s, web.get(s.id)),
        usingOldContent: s.enabled && (BUSY.includes(s.status) || s.status === "failed") && old.has(s.id),
      })),
      total: Number(total), page, pageSize: LIST_PAGE, counts, ...usage, limits: await limits(ctx.db),
      learning: learningStatus((await knowledgeSummary(ctx, [id])).get(id)!),
      // 줄을 읽은 뒤에 읽기가 끝날 수 있다. 보여 주는 줄이 "읽는 중"이면 화면이 다시 읽게 busy로 한다(아니면 그 줄이 "읽는 중"에 머문다)
      busy: !!busy || rows.some((s) => BUSY.includes(s.status)),
    };
  },
});

async function findSource(ctx: Ctx, agentId: VerifiedAgentId, sourceId: number): Promise<Source> {
  const [s] = await ctx.db.select().from(sources).where(and(eq(sources.id, sourceId), eq(sources.agentId, agentId))).limit(1);
  if (!s) throw notFound();
  return s;
}
const sourceDocs = (ctx: Ctx, agentId: VerifiedAgentId, sourceId: number): Promise<(typeof documents.$inferSelect)[]> =>
  ctx.db.select().from(documents).where(and(eq(documents.sourceId, sourceId), eq(documents.agentId, agentId))).orderBy(asc(documents.id));
const ONE = S.obj({ agentId: S.int(), sourceId: S.int() }, ["agentId", "sourceId"]);

defineAction({
  name: "source_get", kind: "read", verb: "agent.read", input: ONE,
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    const s = await findSource(ctx, id, i.sourceId);
    // 웹 자료는 도는 수집이 만든(아직 적용하지 않은) 줄을 뺀다
    const docs = (await sourceDocs(ctx, id, s.id)).filter((d) => !d.fetchMeta?.fresh);
    return {
      id: s.id, type: s.type, title: s.title, status: s.status, enabled: s.enabled, error: s.error, errorText: errorText(s.error),
      createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt), ...missingOf(s),
      documents: docs.map((d) => ({ id: d.id, title: d.title, url: d.url, content: d.content ?? "", charCount: d.charCount, status: d.status, errorCode: d.errorCode })),
      edit: s.type === "text" ? { body: String(s.config.body ?? "") } : s.type === "qa" ? { questions: (s.config.questions ?? []) as string[], answer: String(s.config.answer ?? "") } : null,
    };
  },
});

// ── 쓰기 액션 ────────────────────────────────────
defineAction({
  name: "source_save_text", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), title: S.str({ maxLength: 400 }), body: S.str() }, ["agentId", "title", "body"]),
  async handler(ctx, actor, i: { agentId: number; sourceId?: number; title: string; body: string }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    const title = sourceTitle(i.title), body = longText(i.body, "본문");
    const v: NewSource = { type: "text", title, config: { body }, content: body };
    if (i.sourceId === undefined) return { sourceId: (await createSource(ctx, actor, id, v)).sourceId };
    await updateSource(ctx, id, i.sourceId, v);
    return { sourceId: i.sourceId };
  },
});

defineAction({
  name: "source_save_qa", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), title: S.str({ maxLength: 400 }), questions: S.arr(S.str({ maxLength: QA_QUESTION_MAX * 2 }), { maxItems: QA_MAX_QUESTIONS }), answer: S.str() }, ["agentId", "title", "questions", "answer"]),
  async handler(ctx, actor, i: { agentId: number; sourceId?: number; title: string; questions: string[]; answer: string }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    return saveQaSource(ctx, actor, id, i);
  },
});

defineAction({
  name: "source_rename", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), title: S.str({ maxLength: 400 }) }, ["agentId", "sourceId", "title"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    const title = sourceTitle(i.title), at = nowOf(ctx), now = new Date(at);
    const reindex = await ctx.db.transaction(async (tx: any) => {
      const s = await lockSource(tx, id, i.sourceId);
      if (s.title === title) return false;
      notBusy(s);
      // 웹 자료의 문서 제목은 쪽 제목이라 자료 이름만 바꾼다. 나머지는 제목이 색인에 들어가므로 다시 색인한다
      // 아직 변환하지 못한 문서도 이름만 바꾼다. 색인할 글이 없고, 변환은 "다시 읽기"가 시작한다
      const unread = s.type === "file" && needsConvert(String(s.config.filename ?? "")) && (await unreadFile(tx, id, s.id));
      if (unread) await tx.update(documents).set({ title }).where(eq(documents.id, unread.id));
      const again = s.type !== "web" && !unread;
      await tx.update(sources).set({ title, updatedAt: now, ...(again ? { status: "queued", error: null } : {}) }).where(eq(sources.id, s.id));
      if (again) await tx.update(documents).set({ ...requeued(now), title }).where(and(eq(documents.sourceId, s.id), eq(documents.agentId, id)));
      return again;
    });
    if (reindex) await enqueueIngest(ctx.db, ctx.scheduler, id, i.sourceId, at);
    return { ok: true };
  },
});

defineAction({
  name: "source_set_enabled", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), enabled: S.bool() }, ["agentId", "sourceId", "enabled"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    const r = await ctx.db.update(sources).set({ enabled: i.enabled, updatedAt: new Date(nowOf(ctx)) }).where(and(eq(sources.id, i.sourceId), eq(sources.agentId, id))).returning({ id: sources.id });
    if (!r.length) throw notFound();
    return { ok: true };
  },
});

defineAction({
  name: "source_delete", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceIds: S.arr(S.int(), { maxItems: BULK_MAX }) }, ["agentId", "sourceIds"]),
  async handler(ctx, actor, i: { agentId: number; sourceIds: number[] }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    if (!i.sourceIds.length) return { deleted: 0 };
    const gone = await ctx.db.transaction(async (tx: any) => {
      const own: { id: number; type: string }[] = await tx.select({ id: sources.id, type: sources.type }).from(sources)
        .where(and(eq(sources.agentId, id), inArray(sources.id, i.sourceIds))).orderBy(asc(sources.id)).for("update");
      if (!own.length) return { deleted: 0, files: [] as (string | null)[] };
      const ids = own.map((s) => s.id);
      const files: { key: string | null }[] = await tx.select({ key: documents.storageKey }).from(documents).where(and(eq(documents.agentId, id), inArray(documents.sourceId, ids)));
      // 문서와 조각은 외래 키가 함께 지운다. 이 트랜잭션이 끝나면 검색되지 않는다
      await tx.delete(sources).where(and(eq(sources.agentId, id), inArray(sources.id, ids)));
      for (const s of own) await audit(tx, auditActor(actor), "source.delete", { agentId: id, targetId: s.id, detail: { type: s.type } });
      return { deleted: own.length, files: files.map((f) => f.key) };
    });
    await deleteFiles(ctx.storage, gone.files);
    return { deleted: gone.deleted };
  },
});

defineAction({
  name: "source_retry", kind: "write", verb: "source.write", input: ONE,
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    const at = nowOf(ctx), now = new Date(at);
    const convert = await retryConvert(ctx, id, i.sourceId, at);
    if (convert) { await enqueueIngest(ctx.db, ctx.scheduler, id, i.sourceId, at); return { ok: true, convert }; }
    const web = await ctx.db.transaction(async (tx: any) => {
      const s = await lockSource(tx, id, i.sourceId);
      notBusy(s);
      // 웹 자료: 수집이 실패했으면 다시 수집하고, 색인만 실패했으면 고른 쪽만 다시 색인한다(고르지 않은 쪽은 색인하지 않는다)
      if (s.type === "web") return retryWeb(tx, s, now);
      // 읽은 글이나 원본 파일이 있는 문서만 다시 읽는다
      const again = await tx.update(documents).set(requeued(now))
        .where(and(eq(documents.sourceId, s.id), eq(documents.agentId, id), or(isNotNull(documents.content), isNotNull(documents.storageKey)))).returning({ id: documents.id });
      if (!again.length) throw invalid("다시 읽을 내용이 없습니다.");
      await tx.update(sources).set({ status: "queued", error: null, updatedAt: now }).where(eq(sources.id, s.id));
      return null;
    });
    if (web?.run) await enqueueWeb(ctx.db, ctx.scheduler, id, i.sourceId, web.run, at);
    if (!web || web.ingest) await enqueueIngest(ctx.db, ctx.scheduler, id, i.sourceId, at);
    return { ok: true };
  },
});

// ── 내보내기 ──────────────────────────────
/** 한 번에 하나. 서버에 내보내기 파일을 저장하지 않는다. 감사 기록을 쓰므로 화면은 actions.run으로 부른다 */
defineAction({
  name: "source_export", kind: "read", verb: "agent.read", input: ONE,
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    const s = await findSource(ctx, id, i.sourceId);
    const name = cleanFileName(s.title) || `source-${s.id}`;
    let out: { filename: string; mime: string; content: string };
    if (s.type === "file") {
      // 원본이 아니라 뽑은 글이다
      const content = (await sourceDocs(ctx, id, s.id)).map((d) => d.content ?? "").filter(Boolean).join("\n\n");
      if (!content) throw new AppError("EXPORT_UNSUPPORTED", "읽은 글이 없어 내보낼 수 없습니다.");
      out = { filename: `${name}.txt`, mime: "text/plain;charset=utf-8", content };
    } else if (s.type === "text") out = { filename: `${name}.md`, mime: "text/markdown;charset=utf-8", content: String(s.config.body ?? "") };
    else if (s.type === "qa") {
      // 번호는 자료의 id다. 다시 가져올 때 고칠 대상을 찾는 값이다
      out = { filename: `${name}.csv`, mime: "text/csv;charset=utf-8", content: toCsv([["번호", "제목", "질문", "답"], [s.id, s.title, ((s.config.questions ?? []) as string[]).join("\n"), String(s.config.answer ?? "")]]) };
    } else throw new AppError("EXPORT_UNSUPPORTED");
    await audit(ctx.db, auditActor(actor), "source.export", { agentId: id, targetId: s.id, detail: { type: s.type } });
    return out;
  },
});
