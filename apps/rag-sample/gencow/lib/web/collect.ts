/**
 * gencow/lib/web/collect.ts — 웹 자료의 수집. 작업 종류 `web_discover`, `web_resync`.
 * 읽기는 Cloudflare Browser Rendering `/crawl`이 한다(lib/web/crawler-client.ts).
 *  - 링크 따라가기 방식은 **사이트 작업 하나**로 읽는다: Cloudflare가 시작 주소에서 같은 호스트의 링크와 사이트맵을 따라가며 robots.txt를 지킨다.
 *    앱은 결과를 쪽마다 받아 범위, 포함·제외 규칙, 쪽 상한, 본문, 덮어쓰기와 삭제를 판단한다.
 *  - 한 쪽 방식, 다시 넣은 쪽, `auto`에서 글이 적어 브라우저로 다시 읽는 쪽은 **한 쪽 작업**(`limit: 1`)으로 읽는다(자료당 `WEB_INFLIGHT`개까지).
 *
 * 두 걸음이다.
 *  1. 읽기: 결과를 문서의 `fetchMeta.staged`에 **담아만 둔다.** 본문, 상태, 색인은 바뀌지 않는다. 새 쪽은 숨긴 줄(`fresh`)이다.
 *  2. 적용: 수집이 끝나면 덮어쓰기와 삭제를 한 트랜잭션으로 한다. 전에 읽은 쪽이 줄면 적용하지 않고 확인을 기다린다.
 *     수집이 실패하면(시작 주소, Cloudflare 장애, 인증) 담아 둔 것을 버린다. 그래서 실패한 수집은 아무것도 덮어쓰거나 지우지 않는다.
 *
 * 지키는 것:
 *  - `not_found`: 서로 다른 작업의 관측이 두 번 이어질 때만 지운다.
 *  - 그 밖의 실패, 모르는 까닭, Cloudflare 오류, 작업 실패, 확인을 지나지 못한 결과: 덮어쓰지도 지우지도 않는다. 그런 쪽이 있는 수집은 "목록에 없음"으로 지우지 않는다.
 *  - 쪽 상한에 닿은 수집은 "목록에 없음"으로 지우지 않는다.
 *  - 사람이 뺀 쪽은 지우지 않는다(지우면 다시 나타났을 때 저절로 색인된다).
 * 조건부 요청(ETag)과 일부만 읽은 결과는 Cloudflare에 없어 쓰지 않는다.
 * 로그에는 코드만 남긴다. 읽은 글, 주소, 토큰을 남기지 않는다.
 */
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { agents, chunks, documents, ingestJobs, sources, unwrapJson } from "../../schema";
import {
  INGEST_SWEEP_BATCH, LEASE_MS, MAX_EXTRACT_CHARS, MAX_JOB_FAILURES, JOB_BACKOFF_SEC, WEB_INFLIGHT, WEB_LATER_MAX_MS, WEB_LATER_MS,
  WEB_MAX_PAGES, WEB_MIN_TEXT, WEB_PAGE_ATTEMPTS, WEB_POLL_MAX_MS, WEB_POLL_MIN_MS, WEB_POLL_MS, WEB_SHRINK_CONFIRM, WEB_SHRINK_TEXT_RATIO,
} from "../../constants";
import { LeaseLost, enqueueJob, registerJob, type BatchResult, type JobEnv, type JobKind, type JobRow, type Lease, type Scheduler } from "../jobs";
import { enqueueIngest, refreshSource } from "../ingest";
import { webEnabled } from "../features";
import { charLength, clamp, env, rand } from "../pure";
import { AppError, invalid } from "../errors";
import type { VerifiedAgentId } from "../data/types";
import { CrawlerError, crawlerFromEnv, type CrawlerClient } from "./crawler-client";
import { BLOCKED_REASONS, fromRecord, type Verified } from "./verify";
import { extractPage, hostOf, pageKey, ruledOut } from "./links";

export type RunKind = "discover" | "resync" | "refetch";
/** `sources.config`(웹). 위의 여섯은 사람이 고른 값이고 나머지는 수집의 상태다 */
export type WebConfig = {
  mode: "page" | "crawl"; url: string; include: string[]; exclude: string[]; includeQuery: boolean; render: "auto" | "always";
  /** 링크를 따라갈 깊이의 상한(시작 쪽에서 몇 번까지). 없으면 쪽 상한까지 */
  depth?: number | null;
  /** 사람이 쪽을 한 번이라도 골랐다 */
  reviewed?: boolean;
  /** 발견한 결과가 고르기를 기다린다 */
  awaitingReview?: boolean;
  collecting?: boolean;
  runNo?: number;
  /** 수집 실행의 번호표. 작업의 cursor가 이 값과 다르면 새 수집이다. 멱등 키에도 들어간다 */
  runToken?: string;
  runKind?: RunKind;
  progress?: { read: number; found: number; capped: boolean };
  /** 마지막 수집이 실패했을 때 Cloudflare의 오류 코드(`cf_1001`, `http_400`, `job_errored` 따위). 토큰이나 응답 글은 담지 않는다. 원인을 볼 때만 쓴다 */
  lastCode?: string | null;
  confirm?: { run: number; kind: RunKind; lost: number } | null;
};
type Staged =
  | { kind: "content"; readState: "ok" | "partial"; method: "never" | "always"; etag: string | null; lastModified: string | null; url: string; links: string[]; chars: number; changed: boolean; shrunk?: boolean; content?: string; title?: string }
  /** 가진 글이 없는 쪽의 새 상태 */
  | { kind: "state"; state: string; url: string; links?: string[] }
  /** 가진 글은 두고, "줄어든 쪽"으로만 센다 */
  | { kind: "lost" }
  | { kind: "remove" }
  | { kind: "ruled" };
/** `documents.fetchMeta`(웹 쪽) */
export type PageMeta = {
  /** 같은 쪽인지 견주는 열쇠 */
  key: string;
  /** 서비스에 보내는 주소. `documents.url`은 결과의 최종 주소다 */
  req: string;
  /** 도는(또는 확인을 기다리는) 수집이 만든 줄. 화면에 보이지 않는다 */
  fresh?: boolean;
  selected?: boolean;
  excludedBy?: "user" | "rule" | null;
  /** 가진(가졌던) 글의 상태 */
  readState?: "ok" | "partial" | null;
  chars?: number;
  /** 본문을 얻은 방식 */
  method?: "never" | "always";
  etag?: string | null;
  lastModified?: string | null;
  links?: string[];
  notFound?: { count: number; jobId: string; observedAt: string } | null;
  lastReason?: string | null;
  /** 이번 수집의 목록에 없었지만 지우지 않았다 */
  missing?: boolean;
  /** 색인한 뒤에 글이 바뀌었다 */
  dirty?: boolean;
  /** 뺀 쪽을 다시 넣어 새로 읽어야 한다 */
  refetch?: boolean;
  plan?: "delete" | "ruled" | "missing" | "keep" | null;
  staged?: Staged | null;
};
/** 글 본문(`content`, `staged.content`)을 뺀 줄. 쪽이 많아도 메모리에 본문을 한꺼번에 올리지 않는다 */
export type PageRow = { id: number; status: string; title: string; url: string | null; fetchState: string | null; charCount: number; errorCode: string | null; hasContent: boolean; meta: PageMeta };
const pageColumns = {
  id: documents.id, status: documents.status, title: documents.title, url: documents.url, fetchState: documents.fetchState, charCount: documents.charCount, errorCode: documents.errorCode,
  hasContent: sql<boolean>`${documents.content} is not null`, meta: sql<PageMeta>`coalesce(${documents.fetchMeta}, '{}'::jsonb) #- '{staged,content}'`.mapWith((v: unknown) => unwrapJson(v) as PageMeta),
};
export const pageRows = (db: any, sourceId: number): Promise<PageRow[]> => db.select(pageColumns).from(documents).where(eq(documents.sourceId, sourceId)).orderBy(asc(documents.id));
async function rowByKey(db: any, sourceId: number, key: string): Promise<PageRow | null> {
  const [r] = await db.select(pageColumns).from(documents).where(and(eq(documents.sourceId, sourceId), sql`${documents.fetchMeta}->>'key' = ${key}`)).orderBy(asc(documents.id)).limit(1);
  return r ?? null;
}
/** 답에 쓸 수 있는 글을 가진 쪽 */
export const holds = (r: Pick<PageRow, "hasContent" | "meta">) => r.hasContent && !!r.meta.readState && !r.meta.excludedBy;

// ── 화면의 까닭(crawler-interface 4.4) ─────────────
const NOT_ALLOWED_TEXT = "허용하지 않는 주소입니다";
const REASON_TEXT: Record<string, string> = {
  no_text: "읽을 글이 없습니다",
  not_allowed: NOT_ALLOWED_TEXT,
  robots: "사이트가 자동 읽기를 허용하지 않습니다(robots.txt나 Content Signals)",
  login: "로그인이 필요해 보입니다. 공개 페이지만 읽습니다",
  forbidden: "사이트가 막았습니다. 사이트 관리자에게 CloudflareBrowserRenderingCrawler를 허용해 달라고 요청해 주세요",
  not_found: "사이트가 없는 쪽이라고 답했습니다",
  busy: "사이트가 바쁩니다. 나중에 다시 읽어 주세요",
  redirect_other_site: "다른 주소로 넘어갑니다",
  unreachable: "읽지 못했습니다. 사이트에 접속하지 못했습니다",
  timeout: "읽지 못했습니다. 시간이 너무 오래 걸렸습니다",
  too_large: "읽지 못했습니다. 쪽이 너무 큽니다",
  http_error: "읽지 못했습니다. 사이트가 오류로 답했습니다",
  not_html: "읽지 못했습니다. 웹페이지가 아닙니다. 문서 파일은 파일로 올려 주세요",
  render_failed: "읽지 못했습니다. 브라우저로 그리지 못했습니다",
};
const UNKNOWN_TEXT = "지금은 읽지 못합니다. 다시 시도해 주세요";
/** 화면에 내는 상태 값. 허용하지 않는 주소의 자세한 사유는 하나로 묶는다 */
export const publicState = (state: string) => (BLOCKED_REASONS.has(state) ? "not_allowed" : state);
export const reasonText = (state: string) => REASON_TEXT[publicState(state)] ?? UNKNOWN_TEXT;
const startText = (reason: string) => (reason === "redirect_other_site" ? "다른 주소로 넘어갑니다. 브라우저 주소창에 뜨는 최종 주소를 넣어 주세요" : `시작 주소를 읽지 못했습니다. ${reasonText(reason)}`);
/** `sources.error`의 웹 코드와 문구 */
export const WEB_ERROR_TEXT: Record<string, string> = {
  ...Object.fromEntries([...Object.keys(REASON_TEXT)].map((r) => [`web_${r}`, startText(r)])),
  web_unavailable: "지금은 읽지 못합니다. 이미 읽은 내용은 그대로 씁니다. 잠시 뒤 다시 시도해 주세요",
  web_unauthorized: "웹 읽기 설정에 문제가 있습니다. 설치한 관리자에게 설정 확인을 요청해 주세요",
  web_disabled: "이 설치에는 웹 읽기가 켜져 있지 않습니다",
  web_job_failed: "읽는 중에 문제가 생겼습니다. 다시 시도해 주세요",
  web_canceled: "읽기를 취소했습니다. 이미 읽은 내용은 그대로 씁니다. 다시 읽으려면 \"다시 시도\"를 눌러 주세요",
};
const startError = (reason: string) => { const code = `web_${publicState(reason)}`; return WEB_ERROR_TEXT[code] ? code : "web_unavailable"; };

// ── 수집을 시작하고 버리기(액션이 부른다) ──────────
const jobKind = (kind: RunKind): JobKind => (kind === "discover" ? "web_discover" : "web_resync");
const OPEN_WEB_KINDS = ["web_discover", "web_resync"];
export const enqueueWeb = (db: any, scheduler: Scheduler, agentId: number, sourceId: number, kind: RunKind, now?: number) =>
  enqueueJob(db, scheduler, { agentId, kind: jobKind(kind), dedupe: `web:${sourceId}`, sourceId }, now);
/** 아직 한 번도 고르지 않았거나 고르기를 기다리면 발견이고, 아니면 다시 읽기(새 쪽을 바로 색인)다 */
export const nextKind = (cfg: WebConfig): RunKind => (cfg.reviewed && !cfg.awaitingReview ? "resync" : "discover");

// 글자로 넘겨 SQL에서 jsonb로 바꾼다(schema.ts의 `jsonb`와 같은 까닭)
const mergeConfig = (patch: Partial<WebConfig>) => sql`${sources.config} || ${JSON.stringify(patch)}::text::jsonb`;
const mergeMeta = (patch: Partial<PageMeta>) => sql`coalesce(${documents.fetchMeta}, '{}'::jsonb) || ${JSON.stringify(patch)}::text::jsonb`;

/** 담아 둔 것을 버린다: 숨긴 새 줄은 지우고, 나머지는 `staged`와 `plan`만 없앤다 */
export async function discardStaged(tx: any, sourceId: number) {
  await tx.delete(documents).where(and(eq(documents.sourceId, sourceId), sql`${documents.fetchMeta}->>'fresh' = 'true'`));
  await tx.update(documents).set({ fetchMeta: sql`${documents.fetchMeta} - 'staged' - 'plan'` }).where(and(eq(documents.sourceId, sourceId), sql`${documents.fetchMeta} is not null`));
}
/** 새 수집을 시작한다(자료 줄을 잠근 트랜잭션 안에서). 작업은 트랜잭션 뒤에 `enqueueWeb`으로 넣는다 */
export async function startRun(tx: any, source: { id: number; config: Record<string, any> }, kind: RunKind, now: Date) {
  await discardStaged(tx, source.id);
  const cfg = source.config as WebConfig;
  const next: WebConfig = { ...cfg, collecting: true, runKind: kind, runToken: rand(12), runNo: (cfg.runNo ?? 0) + 1, confirm: null, lastCode: null, progress: { read: 0, found: 0, capped: false } };
  await tx.update(sources).set({ config: next, status: "queued", error: null, updatedAt: now }).where(eq(sources.id, source.id));
}

/**
 * "다시 시도"(`source_retry`, 자료 줄을 잠근 트랜잭션 안에서). 수집이 실패했으면 다시 수집하고, 색인이 실패했으면 고른 쪽만 다시 색인한다.
 * 돌려주는 값은 트랜잭션 뒤에 넣을 작업이다.
 */
export async function retryWeb(tx: any, source: { id: number; status: string; error: string | null; config: Record<string, any> }, now: Date): Promise<{ run: RunKind | null; ingest: boolean }> {
  const cfg = source.config as WebConfig;
  const run = async (kind: RunKind) => {
    if (!webEnabled()) throw new AppError("WEB_DISABLED");
    await startRun(tx, source, kind, now);
    return kind;
  };
  if (cfg.collecting) throw new AppError("SOURCE_BUSY");
  // 실패한 것과 같은 종류로 다시 한다(다시 발견이 실패했으면 다시 발견해 고르기를 받는다)
  if (source.error?.startsWith("web_")) return { run: await run(cfg.runKind ?? nextKind(cfg)), ingest: false };
  const picked = (await pageRows(tx, source.id)).filter((r) => !r.meta.fresh && r.meta.selected && !r.meta.excludedBy);
  const index = picked.filter((r) => r.hasContent && (r.status === "failed" || r.status === "pending")).map((r) => r.id);
  if (index.length) await tx.update(documents).set({ status: "pending", attempts: 0, errorCode: null, updatedAt: now }).where(inArray(documents.id, index));
  if (picked.some((r) => r.meta.refetch && !r.hasContent)) return { run: await run("refetch"), ingest: index.length > 0 };
  if (!index.length) {
    if (source.status !== "failed") throw invalid("다시 읽을 내용이 없습니다.");
    return { run: await run(nextKind(cfg)), ingest: false };
  }
  await tx.update(sources).set({ updatedAt: now }).where(eq(sources.id, source.id));
  await refreshSource(tx, source.id, now);
  return { run: null, ingest: true };
}

// ── 뺀 쪽 ───────────────────────────────────────
/** 쪽을 뺀다: 조각과 글을 지운다. 이 트랜잭션이 끝나면 검색되지 않는다. 읽은 상태와 글자 수는 다시 넣을 때를 위해 남긴다 */
export async function excludePage(tx: any, row: PageRow, by: "user" | "rule", now: Date, extra: Partial<PageMeta> = {}) {
  await tx.delete(chunks).where(eq(chunks.documentId, row.id));
  const meta: PageMeta = { ...row.meta, ...extra, selected: false, excludedBy: by, fresh: false, staged: null, plan: null, missing: false, dirty: false, refetch: false, etag: null, lastModified: null };
  await tx.update(documents).set({ fetchState: "excluded", fetchMeta: meta, content: null, contentHash: null, charCount: 0, qaKeys: [], status: "skipped", errorCode: null, attempts: 0, updatedAt: now }).where(eq(documents.id, row.id));
}

// ── 작업의 진행 위치 ────────────────────────────
/**
 * Cloudflare 작업 하나. `site`는 사이트 전체를 읽는 작업(결과가 여러 쪽)이고, 아니면 한 쪽만 읽는 작업이다
 * (한 쪽 방식, 다시 넣은 쪽, 글이 적어 브라우저로 다시 읽는 쪽).
 */
type Entry = { k: string; u: string; render: "never" | "always"; attempt: number; site?: boolean; jobId?: string; pollAt?: number; reading?: boolean; next?: string | null };
type Item = { k: string; u: string; render?: "never" | "always"; site?: boolean };
type Cursor = {
  token: string; run: number;
  /** 사이트 전체를 Cloudflare가 읽는 수집이다(링크 따라가기는 Cloudflare가 한다) */
  site: boolean;
  queue: Item[];
  /** 읽을(읽은) 쪽의 열쇠. `WEB_MAX_PAGES`까지 */
  seen: string[];
  /** 규칙에 걸러져 읽지 않는 쪽의 열쇠 */
  ruled: string[];
  /** 결과를 이미 적은 쪽의 열쇠(같은 쪽이 결과에 두 번 와도 한 번만 적는다) */
  done: string[];
  /**
   * 사이트 작업에서 읽지 못한 쪽(실패, 읽을 글 없음)이 전에 가졌던 링크의 열쇠. 읽지는 않지만 목록에 있는 것으로 본다.
   * Cloudflare는 그 쪽을 지나 아래 쪽에 닿지 못했을 수 있다. 그 아래 쪽을 "목록에 없음"으로 지우지 않는다
   */
  kept?: string[];
  /** 넘겨 보낸 곳의 열쇠 → 그 글을 가진 쪽의 열쇠(같은 글을 두 줄로 만들지 않는다) */
  alias: Record<string, string>;
  inflight: Entry[];
  read: number; capped: boolean;
  /** 이 수집에 있으면 "목록에 없음" 삭제를 하지 않는다 */
  partial: boolean; error: boolean;
  startSeen: boolean;
  svcFails: number; holdUntil?: number; submitHold?: number;
  /** 마지막 Cloudflare 오류 코드(진단용) */
  lastCode?: string;
};
type Observation =
  | { type: "ok"; url: string; title: string; text: string; links: string[]; complete: boolean; method: "never" | "always"; etag: string | null; lastModified: string | null }
  | { type: "no_text"; url: string; links: string[]; complete: boolean }
  | { type: "fail"; reason: string; jobId: string; observedAt: string }
  /** 쪽을 관측하지 못했다(Cloudflare 오류, 모르는 까닭, 작업 실패, 확인을 지나지 못한 결과) */
  | { type: "unread"; reason: string };

type Run = { env: JobEnv; lease: Lease; agentId: VerifiedAgentId; sourceId: number; cfg: WebConfig; cur: Cursor; counts: Record<string, number> };
type Ended = BatchResult;
const at = (env: JobEnv) => new Date(env.now());
const startKeyOf = (cfg: WebConfig) => pageKey(cfg.url, cfg.includeQuery);
const count = (R: Run, k: string) => { R.counts[k] = (R.counts[k] ?? 0) + 1; };
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** 이 수집만 쓰는 트랜잭션: 임대 → 에이전트 → 자료 순으로 잠근다. 대상이 사라졌거나 다른 수집으로 바뀌었으면 LeaseLost */
async function withRun<T>(R: Run, fn: (tx: any, source: typeof sources.$inferSelect) => Promise<T>): Promise<T> {
  return R.env.db.transaction(async (tx: any) => {
    await R.lease.guard(tx);
    const [agent] = await tx.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, R.agentId)).for("no key update");
    const [source] = await tx.select().from(sources).where(and(eq(sources.id, R.sourceId), eq(sources.agentId, R.agentId))).for("no key update");
    if (!agent || agent.deletedAt || !source || (source.config as WebConfig).runToken !== R.cur.token) throw new LeaseLost();
    return fn(tx, source);
  }) as Promise<T>;
}

/**
 * 이 열쇠의 글을 이미 가진 줄: 열쇠가 같은 줄, 또는 넘겨 보낸 최종 주소가 그 열쇠인 쓰는 중인 줄.
 * 링크 목록을 뺀 칸만 읽는다. 시작 쪽에는 부르지 않는다: 시작 쪽의 줄은 언제나 있어야 한다.
 */
async function ownerOf(tx: any, R: Run, key: string): Promise<{ key: string; req: string } | null> {
  const rows: { url: string | null; key: string; req: string; using: boolean }[] = await tx.select({
    url: documents.url, key: sql<string>`${documents.fetchMeta}->>'key'`, req: sql<string>`${documents.fetchMeta}->>'req'`,
    using: sql<boolean>`${documents.content} is not null and coalesce(${documents.fetchMeta}->>'fresh', '') <> 'true'`,
  }).from(documents).where(eq(documents.sourceId, R.sourceId)).orderBy(asc(documents.id));
  // 이번 적용에서 빠질 줄(새 규칙에 걸린 줄)에 글을 맡기지 않는다
  return rows.find((r) => r.key === key) ?? rows.find((r) => r.using && !!r.url && pageKey(r.url, R.cfg.includeQuery) === key && !ruledOut(r.req, R.cfg.include, R.cfg.exclude)) ?? null;
}

async function freshRow(tx: any, R: Run, key: string, url: string, title: string, staged: Staged | null): Promise<PageRow> {
  const meta: PageMeta = { key, req: url, fresh: true, selected: false, links: [], staged };
  const [r] = await tx.insert(documents).values({ sourceId: R.sourceId, agentId: R.agentId, title: title.slice(0, 300), url, mimeType: "text/html", status: "skipped", fetchMeta: meta, createdAt: at(R.env), updatedAt: at(R.env) }).returning({ id: documents.id });
  return { id: r.id, status: "skipped", title, url, fetchState: null, charCount: 0, errorCode: null, hasContent: false, meta };
}

/** 찾은 링크를 줄에 더한다: 같은 호스트만, 규칙에 걸리면 읽지 않고 "뺌" 줄을 만든다, 쪽 상한에 닿으면 표시한다 */
async function addLinks(tx: any, R: Run, links: string[]) {
  const { cfg, cur } = R;
  // 사이트 작업이면 링크는 Cloudflare가 따라간다
  if (cfg.mode !== "crawl" || cfg.runKind === "refetch" || cur.site) return;
  const host = hostOf(cfg.url), seen = new Set(cur.seen), ruled = new Set(cur.ruled);
  for (const link of links) {
    if (hostOf(link) !== host) continue;
    const k = pageKey(link, cfg.includeQuery);
    if (seen.has(k) || ruled.has(k) || cur.alias[k]) continue;
    if (ruledOut(link, cfg.include, cfg.exclude)) {
      if (ruled.size >= maxPages()) continue;
      ruled.add(k); cur.ruled.push(k);
      if (!(await rowByKey(tx, R.sourceId, k))) await freshRow(tx, R, k, link, decodeSafe(new URL(link).pathname), { kind: "ruled" });
      continue;
    }
    if (cur.seen.length >= maxPages()) { cur.capped = true; continue; }
    seen.add(k); cur.seen.push(k); cur.queue.push({ k, u: link });
  }
}
/**
 * 한 수집의 쪽 상한(사이트 작업의 `limit`). 설치에서 `RAG_WEB_MAX_PAGES`로 줄일 수 있다(`WEB_MAX_PAGES`보다 크게는 못 한다).
 * Cloudflare 무료 요금제는 작업당 100쪽이라 200을 보내면 거절한다(2026-11-29 dev 앱에서 HTTP 400).
 */
export const maxPages = () => { const n = Number(env("RAG_WEB_MAX_PAGES")); return Number.isInteger(n) && n >= 1 ? Math.min(n, WEB_MAX_PAGES) : WEB_MAX_PAGES; };
const decodeSafe = (s: string) => { try { return decodeURI(s); } catch { return s; } };
/** 사이트 작업에서 읽지 못한 쪽이 가졌던 링크를 "목록에 있음"으로 둔다(`Cursor.kept`) */
function keepLinks(R: Run, links: string[]) {
  const { cfg, cur } = R, host = hostOf(cfg.url), kept = new Set(cur.kept ?? []);
  for (const link of links) {
    if (kept.size >= maxPages()) break;
    if (hostOf(link) === host && !ruledOut(link, cfg.include, cfg.exclude)) kept.add(pageKey(link, cfg.includeQuery));
  }
  cur.kept = [...kept];
}

/** 관측 하나를 적는다. 다시 받아도(배치가 다시 돌아도) 결과가 같다 */
async function settle(R: Run, entry: Entry, obs: Observation): Promise<void> {
  await withRun(R, async (tx) => {
    const { cfg, cur } = R, now = at(R.env);
    let row = await rowByKey(tx, R.sourceId, entry.k);
    if (!row) {
      // 넘겨 보낸 곳이 다른 쪽이면 같은 글이 두 줄이 되지 않게 한다
      if (cur.alias[entry.k]) { cur.read++; await saveProgress(tx, R, now); return; }
      if (obs.type === "ok" || obs.type === "no_text") {
        const final = pageKey(obs.url, cfg.includeQuery);
        const owner = R.cfg.mode === "crawl" && entry.k !== startKeyOf(R.cfg) ? await ownerOf(tx, R, final) : null;
        if (owner) { // 이미 그 글의 줄이 있다: 새 줄을 만들지 않고 그 쪽이 목록에 남게 읽는다(규칙으로 뺀 쪽은 읽지 않는다)
          if (!cur.seen.includes(owner.key) && !cur.ruled.includes(owner.key)) { cur.seen.push(owner.key); if (!cur.site) cur.queue.push({ k: owner.key, u: owner.req }); }
          await addLinks(tx, R, obs.links);
          cur.read++; await saveProgress(tx, R, now); return;
        }
        if (final !== entry.k) cur.alias[final] = entry.k;
      }
      row = await freshRow(tx, R, entry.k, entry.u, obs.type === "ok" ? obs.title : decodeSafe(new URL(entry.u).pathname), null);
    }
    const held = holds(row), m: PageMeta = { ...row.meta, req: entry.u, staged: null };
    const stored = row.meta.links ?? [];
    let staged: Staged | null = null, follow: string[] = stored;

    if (obs.type === "ok") {
      m.lastReason = null; m.notFound = null;
      if (!obs.complete) cur.partial = true;
      if (held && m.readState === "ok" && !obs.complete) { // 전의 온전한 글과 링크를 둔다
        m.lastReason = "partial"; follow = union(stored, obs.links); count(R, "kept_partial");
      } else {
        const excluded = m.excludedBy === "user";
        let changed = !excluded;
        if (held) {
          const [c] = await tx.select({ same: sql<boolean>`${documents.content} = ${obs.text}` }).from(documents).where(eq(documents.id, row.id));
          changed = !c?.same;
        }
        const chars = charLength(obs.text);
        staged = {
          kind: "content", readState: obs.complete ? "ok" : "partial", method: obs.method, url: obs.url,
          etag: obs.complete ? obs.etag : null, lastModified: obs.complete ? obs.lastModified : null,
          // 일부만 읽은 결과는 저장한 링크를 바꾸지 않는다. 처음 읽는 쪽에는 저장한 것이 없어 이번 것을 둔다(아래 쪽이 지워지지 않게)
          links: obs.complete || !stored.length ? obs.links : stored,
          chars, changed, ...(changed ? { content: obs.text, title: obs.title } : {}),
          ...(held && changed && chars < (m.chars ?? 0) * (1 - WEB_SHRINK_TEXT_RATIO) ? { shrunk: true } : {}),
        };
        follow = obs.complete ? obs.links : union(stored, obs.links);
        count(R, "read");
      }
    } else if (obs.type === "no_text") {
      m.notFound = null;
      if (!obs.complete) cur.partial = true;
      m.lastReason = held && !obs.complete ? "partial" : "no_text";
      if (held) staged = obs.complete ? { kind: "lost" } : null;
      else staged = { kind: "state", state: "no_text", url: obs.url, links: obs.complete || !stored.length ? obs.links : stored };
      follow = union(stored, obs.links);
      count(R, "no_text");
    } else if (obs.type === "fail") {
      m.lastReason = obs.reason;
      if (obs.reason === "not_found") { // 같은 관측(작업 번호나 관측 시각이 같다)은 한 번만 센다
        const prev = m.notFound;
        if (!prev) m.notFound = { count: 1, jobId: obs.jobId, observedAt: obs.observedAt };
        else if (prev.jobId !== obs.jobId && prev.observedAt !== obs.observedAt) m.notFound = { count: prev.count + 1, jobId: obs.jobId, observedAt: obs.observedAt };
      } else m.notFound = null;
      const goneTwice = obs.reason === "not_found" && (m.notFound?.count ?? 0) >= 2;
      if (held) staged = goneTwice ? { kind: "remove" } : { kind: "lost" };
      else staged = { kind: "state", state: obs.reason, url: entry.u };
      if (goneTwice) follow = [];
      count(R, "failed");
    } else {
      cur.error = true;
      m.lastReason = obs.reason;
      if (!held) staged = { kind: "state", state: obs.reason, url: entry.u };
      count(R, "unread");
    }
    m.staged = staged;
    await tx.update(documents).set({ fetchMeta: m }).where(eq(documents.id, row.id));
    if (cur.site && obs.type !== "ok") keepLinks(R, follow);
    else await addLinks(tx, R, follow);
    cur.read++;
    await saveProgress(tx, R, now);
  });
}
const progressOf = (cur: Cursor) => ({ read: cur.read, found: cur.seen.length, capped: cur.capped });
const saveProgress = (tx: any, R: Run, now: Date) => tx.update(sources).set({ config: mergeConfig({ progress: progressOf(R.cur) }), status: "processing", updatedAt: now }).where(eq(sources.id, R.sourceId));

// ── 끝: 계획, 확인, 적용 ────────────────────────
/** 이 수집이 가져온 것을 쪽마다 어떻게 할지 정한다. "줄어든 쪽"(전에 쓰던 쪽이 실패, 사라짐, 크게 줄어듦)의 수를 센다 */
function planRows(R: Run, rows: PageRow[]): { plans: Map<number, NonNullable<PageMeta["plan"]>>; lost: number; usable: number } {
  const { cfg, cur } = R, plans = new Map<number, NonNullable<PageMeta["plan"]>>();
  const listed = new Set([...cur.seen, ...cur.ruled, ...(cur.kept ?? [])]), startKey = startKeyOf(cfg), host = hostOf(cfg.url);
  const deletionAllowed = !cur.partial && !cur.capped && !cur.error;
  let lost = 0, usable = 0;
  // "질의 문자열을 따로 보기"를 끄면 두 줄의 열쇠가 같아질 수 있다. 읽는 줄은 첫 줄 하나다
  const taken = new Set<string>();
  for (const r of rows) {
    const m = r.meta, using = !m.fresh && holds(r) && !!m.selected, lose = () => { if (using) lost++; };
    if (using) usable++;
    const inList = listed.has(m.key) && !taken.has(m.key);
    taken.add(m.key);
    let plan: NonNullable<PageMeta["plan"]> = "keep";
    if (cfg.runKind === "refetch") plan = "keep";
    // 사람이 설정을 바꿔 범위 밖이 된 쪽, 규칙으로 걸러진 쪽은 사람의 뜻이라 확인을 받지 않는다
    else if (cfg.runKind === "discover" && (hostOf(m.req) !== host || (cfg.mode === "page" && m.key !== startKey))) plan = "delete";
    else if (m.key !== startKey && ruledOut(m.req, cfg.include, cfg.exclude)) plan = m.excludedBy === "rule" && !inList && deletionAllowed ? "delete" : "ruled";
    else if (!inList) {
      if (m.excludedBy !== "user") { plan = deletionAllowed ? "delete" : "missing"; if (plan === "delete") lose(); }
    } else if (m.staged?.kind === "remove") { if (m.excludedBy !== "user") { plan = "delete"; lose(); } }
    else if (m.staged?.kind === "lost" || (m.staged?.kind === "content" && m.staged.shrunk)) lose();
    plans.set(r.id, plan);
  }
  return { plans, lost, usable };
}

/** 계획대로 덮어쓰고 지운다(자료 줄을 잠근 트랜잭션 안에서). 확인한 뒤에도 같은 함수를 쓴다. 확인을 기다리는 동안에는 쪽을 고를 수 없다 */
export async function applyRun(tx: any, sourceId: number, kind: RunKind, now: Date) {
  for (const r of await pageRows(tx, sourceId)) {
    const m = r.meta, st = m.staged ?? null, one = eq(documents.id, r.id);
    if (m.plan === "delete" || (m.fresh && !st)) { await tx.delete(documents).where(one); continue; }
    if (m.plan === "ruled" && m.excludedBy !== "user") { await excludePage(tx, r, "rule", now); continue; }
    // 고른 쪽만 새로 읽는 실행은 목록을 돌지 않으므로 "목록에 없었음" 표시를 바꾸지 않는다
    const next: PageMeta = { ...m, fresh: false, staged: null, plan: null, missing: kind === "refetch" ? !!m.missing : m.plan === "missing" };
    const set: Record<string, unknown> = {};
    if (st?.kind === "content") {
      Object.assign(next, { readState: st.readState, method: st.method, links: st.links, chars: st.chars });
      set.url = st.url;
      if (m.excludedBy !== "user") {
        // 처음 읽힌 쪽과 규칙이 풀린 쪽은 고른 것으로 시작한다. 나머지는 전의 선택을 잇는다
        if (!holds(r)) next.selected = true;
        Object.assign(next, { excludedBy: null, etag: st.etag, lastModified: st.lastModified, refetch: false });
        set.fetchState = st.readState;
        if (st.changed) { // 본문은 담아 둔 자리에서 DB 안에서 옮긴다
          set.content = sql`${documents.fetchMeta}->'staged'->>'content'`;
          set.title = sql`${documents.fetchMeta}->'staged'->>'title'`;
          next.dirty = true;
        }
        // 발견은 색인하지 않는다. 그 밖에는 글이 바뀌었거나 색인이 온전하지 않은 쪽만 다시 색인한다
        if (kind !== "discover" && next.selected && (st.changed || r.status !== "ready")) { Object.assign(set, { status: "pending", attempts: 0, errorCode: null }); next.dirty = false; }
        set.updatedAt = now;
      }
    } else if (st?.kind === "state") {
      if (st.links) next.links = st.links;
      if (m.excludedBy !== "user" && !holds(r)) {
        if (m.excludedBy === "rule") Object.assign(next, { excludedBy: null, selected: false });
        Object.assign(set, { fetchState: st.state, url: st.url, updatedAt: now });
      }
    }
    await tx.update(documents).set({ ...set, fetchMeta: next }).where(one);
  }
  const [s] = await tx.select().from(sources).where(eq(sources.id, sourceId));
  const cfg = s.config as WebConfig;
  const config: WebConfig = { ...cfg, collecting: false, confirm: null, ...(kind === "discover" ? { awaitingReview: true } : {}) };
  await tx.update(sources).set({ config, error: null, updatedAt: now, ...(kind !== "refetch" || !s.lastSyncedAt ? { lastSyncedAt: now } : {}) }).where(eq(sources.id, sourceId));
  await refreshSource(tx, sourceId, now);
}
export async function hasPending(db: any, sourceId: number): Promise<boolean> {
  const r = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.sourceId, sourceId), eq(documents.status, "pending"))).limit(1);
  return r.length > 0;
}

async function finishRun(R: Run): Promise<Ended> {
  const kind = R.cfg.runKind ?? "discover";
  const held = await withRun(R, async (tx) => {
    const now = at(R.env), rows = await pageRows(tx, R.sourceId);
    const { plans, lost, usable } = planRows(R, rows);
    for (const r of rows) await tx.update(documents).set({ fetchMeta: mergeMeta({ plan: plans.get(r.id)! }) }).where(eq(documents.id, r.id));
    await saveProgress(tx, R, now);
    // 전에 쓰던 쪽이 줄었으면 적용하지 않고 확인을 받는다. 전부 줄었으면 항상 받는다
    if (kind !== "refetch" && lost > 0 && (lost >= WEB_SHRINK_CONFIRM || lost >= usable)) {
      await tx.update(sources).set({ config: mergeConfig({ collecting: false, confirm: { run: R.cur.run, kind, lost } }), error: null, updatedAt: now }).where(eq(sources.id, R.sourceId));
      await refreshSource(tx, R.sourceId, now);
      return lost;
    }
    await applyRun(tx, R.sourceId, kind, now);
    return 0;
  });
  if (!held && (await hasPending(R.env.db, R.sourceId))) await enqueueIngest(R.env.db, R.env.scheduler, R.agentId, R.sourceId, R.env.now());
  return { done: true, cursor: { token: R.cur.token }, counts: { ...R.counts, ...(held ? { held: held } : {}) } };
}

/**
 * 수집을 실패로 끝낸다: 담아 둔 것을 버리고 아무것도 덮어쓰거나 지우지 않는다. 앞선 내용으로 계속 답한다(자료 줄을 잠근 트랜잭션 안에서).
 * 처음 발견이 시작 주소에서 실패했으면 까닭이 보이게 시작 쪽의 줄 하나는 남긴다.
 */
async function closeFailed(tx: any, sourceId: number, code: string, now: Date) {
  const [s] = await tx.select().from(sources).where(eq(sources.id, sourceId));
  const cfg = s.config as WebConfig, rows = await pageRows(tx, sourceId);
  const start = rows.every((r) => r.meta.fresh) ? rows.find((r) => r.meta.key === startKeyOf(cfg) && r.meta.staged?.kind === "state") : undefined;
  if (start && start.meta.staged?.kind === "state") await tx.update(documents).set({ fetchState: start.meta.staged.state, fetchMeta: { ...start.meta, fresh: false, staged: null, plan: null } }).where(eq(documents.id, start.id));
  await discardStaged(tx, sourceId);
  // 다시 넣었는데 읽지 못한 쪽은 "못 읽음"에 보인다. 다시 시도하면 읽는다
  await tx.update(documents).set({ fetchState: sql`coalesce(${documents.fetchMeta}->>'lastReason', 'unavailable')` })
    .where(and(eq(documents.sourceId, sourceId), sql`${documents.fetchMeta}->>'refetch' = 'true'`, sql`${documents.content} is null`));
  await tx.update(sources).set({ config: { ...cfg, collecting: false, confirm: null }, status: "failed", error: code, updatedAt: now }).where(eq(sources.id, sourceId));
}
/**
 * 읽는 중인 수집을 사람이 취소한다(자료 줄을 잠근 트랜잭션 안에서): 실패로 끝낼 때와 같이 담아 둔 것을 버리고 앞선 내용은 그대로 둔다.
 * 수집의 열쇠를 바꿔서 돌고 있는 작업이 더 쓰지 못하게 한다(`withRun`이 LeaseLost로 멈춘다)
 */
export async function cancelRun(tx: any, sourceId: number, now: Date) {
  await closeFailed(tx, sourceId, "web_canceled", now);
  await tx.update(sources).set({ config: mergeConfig({ runToken: rand(12) }) }).where(eq(sources.id, sourceId));
}
async function failRun(R: Run, code: string): Promise<Ended> {
  await withRun(R, async (tx) => {
    await closeFailed(tx, R.sourceId, code, at(R.env));
    if (R.cur.lastCode) await tx.update(sources).set({ config: mergeConfig({ lastCode: R.cur.lastCode }) }).where(eq(sources.id, R.sourceId));
  });
  console.warn("[web] 수집 실패:", code, R.cur.lastCode ?? "-", R.sourceId);
  return { done: true, cursor: { token: R.cur.token }, counts: { ...R.counts, run_failed: 1 } };
}

// ── 작업 처리기 ─────────────────────────────────
async function initCursor(R: Run): Promise<Cursor> {
  const { cfg } = R, startKey = startKeyOf(cfg);
  const site = cfg.mode === "crawl" && cfg.runKind !== "refetch";
  const base: Cursor = { token: cfg.runToken!, run: cfg.runNo ?? 1, site, queue: [], seen: [], ruled: [], done: [], alias: {}, inflight: [], read: 0, capped: false, partial: false, error: false, startSeen: false, svcFails: 0 };
  R.cur = base;
  await withRun(R, async (tx) => {
    await discardStaged(tx, R.sourceId); // 앞선 실행이 진행 위치를 저장하지 못하고 끊긴 때
    const rows = await pageRows(tx, R.sourceId);
    if (cfg.runKind === "discover") { // "질의 문자열을 따로 보기"가 바뀌었으면 열쇠도 바뀐다
      for (const r of rows) { const key = pageKey(r.meta.req, cfg.includeQuery); if (key !== r.meta.key) await tx.update(documents).set({ fetchMeta: mergeMeta({ key }) }).where(eq(documents.id, r.id)); }
    }
    base.queue = cfg.runKind === "refetch" ? rows.filter((r) => r.meta.refetch).map((r) => ({ k: r.meta.key, u: r.meta.req })) : [{ k: startKey, u: cfg.url, ...(site ? { site: true } : {}) }];
    base.seen = base.queue.map((q) => q.k);
    await saveProgress(tx, R, at(R.env));
  });
  return base;
}

/** 읽을 주소와 방식을 정한다 */
async function prepare(R: Run, item: Item): Promise<Entry> {
  const { cfg } = R;
  if (item.site) return { k: item.k, u: cfg.url, render: cfg.render === "always" ? "always" : "never", attempt: 0, site: true };
  const row = await rowByKey(R.env.db, R.sourceId, item.k), m = row?.meta;
  const isStart = cfg.runKind !== "refetch" && item.k === startKeyOf(cfg);
  const u = isStart ? cfg.url : m?.req ?? item.u; // 같은 쪽은 전에 읽던 주소로 읽는다
  // 다시 읽을 때는 본문을 얻었던 방식을 쓴다. 발견은 처음부터 고른다
  const render = item.render ?? (cfg.render === "always" ? "always" : cfg.runKind !== "discover" && m?.method === "always" ? "always" : "never");
  return { k: item.k, u, render, attempt: 0 };
}
const pollDelay = () => clamp(WEB_POLL_MS, WEB_POLL_MIN_MS, WEB_POLL_MAX_MS);
const laterDelay = (ms: number | undefined) => clamp(ms ?? WEB_LATER_MS, WEB_POLL_MIN_MS, WEB_LATER_MAX_MS);
const drop = (R: Run, e: Entry) => { R.cur.inflight = R.cur.inflight.filter((x) => x !== e); };
const reset = (e: Entry) => { delete e.jobId; delete e.pollAt; delete e.reading; delete e.next; };
/** 새 작업으로 다시 읽게 표시한다. 횟수를 다 썼으면 false */
function again(e: Entry): boolean {
  if (e.attempt + 1 >= WEB_PAGE_ATTEMPTS) return false;
  e.attempt++; reset(e);
  return true;
}
/** Cloudflare에 닿지 못했다: 간격을 늘린다. 계속되면 false */
function backoff(R: Run): boolean {
  R.cur.svcFails++;
  if (R.cur.svcFails >= MAX_JOB_FAILURES) return false;
  R.cur.holdUntil = R.env.now() + JOB_BACKOFF_SEC[Math.min(R.cur.svcFails - 1, JOB_BACKOFF_SEC.length - 1)] * 1000;
  return true;
}
/** 관측을 적고 줄에서 뺀다. 시작 주소를 읽지 못했으면 수집이 끝난다 */
async function conclude(R: Run, e: Entry, obs: Observation): Promise<Ended | null> {
  await settle(R, e, obs);
  drop(R, e);
  if (R.cfg.runKind !== "refetch" && e.k === startKeyOf(R.cfg) && (obs.type === "fail" || obs.type === "unread"))
    return failRun(R, obs.type === "fail" ? startError(obs.reason) : "web_unavailable");
  return null;
}
async function onResult(R: Run, e: Entry, v: Verified, jobId: string): Promise<Ended | null> {
  const o = v.outcome;
  if (o.kind === "skip") return conclude(R, e, { type: "unread", reason: "unavailable" });
  if (o.kind === "fail") return conclude(R, e, o.known ? { type: "fail", reason: o.reason, jobId, observedAt: at(R.env).toISOString() } : { type: "unread", reason: o.reason });
  const page = extractPage(o.body, o.html, o.url), text = page.text.slice(0, MAX_EXTRACT_CHARS).trim();
  if (charLength(text) < WEB_MIN_TEXT) {
    // `auto`는 HTML로 읽은 글이 너무 적으면 그 쪽만 브라우저로 한 번 더 읽는다
    if (R.cfg.render === "auto" && e.render === "never") {
      if (R.cur.inflight.includes(e)) { e.render = "always"; reset(e); }
      else R.cur.queue.push({ k: e.k, u: e.u, render: "always" });
      return null;
    }
    return conclude(R, e, { type: "no_text", url: o.url, links: page.links, complete: true });
  }
  return conclude(R, e, { type: "ok", url: o.url, title: page.title, text, links: page.links, complete: true, method: e.render, etag: null, lastModified: o.lastModified });
}

/** 사이트 작업의 결과 한 묶음: 쪽마다 범위·규칙·상한을 보고 관측으로 적는다 */
async function readSite(R: Run, site: Entry, records: unknown[]): Promise<Ended | null> {
  const { cfg, cur } = R, startKey = startKeyOf(cfg), host = hostOf(cfg.url);
  for (const raw of records) {
    const v = fromRecord(raw, { startHost: host, render: site.render === "always" });
    if (!v) { cur.error = true; cur.lastCode = "bad_record"; count(R, "bad_record"); continue; } // 지우지 않게 한다
    if (v.outcome.kind === "skip") { keepLinks(R, [v.url]); continue; } // Cloudflare가 알지만 읽지 않은 쪽: 지우지 않는다
    const k = pageKey(v.url, cfg.includeQuery), isStart = k === startKey;
    if (cur.done.includes(k)) continue;
    if (!isStart && ruledOut(v.url, cfg.include, cfg.exclude)) {
      if (!cur.ruled.includes(k) && cur.ruled.length < maxPages()) {
        cur.ruled.push(k);
        await withRun(R, async (tx) => { if (!(await rowByKey(tx, R.sourceId, k))) await freshRow(tx, R, k, v.url, decodeSafe(new URL(v.url).pathname), { kind: "ruled" }); });
      }
      continue;
    }
    if (!isStart && !cur.seen.includes(k)) {
      if (cur.seen.length >= maxPages()) { cur.capped = true; continue; }
      cur.seen.push(k);
    }
    if (isStart) cur.startSeen = true;
    cur.done.push(k);
    const ended = await onResult(R, { k, u: isStart ? cfg.url : v.url, render: site.render, attempt: 0 }, v, site.jobId!);
    if (ended) return ended;
  }
  return null;
}

/** 비어 있는 자리만큼 작업을 건다 */
async function submit(R: Run, crawler: CrawlerClient): Promise<{ ended?: Ended; progressed: boolean }> {
  const { cur, env } = R;
  let progressed = false;
  for (;;) {
    if (env.signal?.aborted || (cur.holdUntil ?? 0) > env.now() || (cur.submitHold ?? 0) > env.now()) break;
    let e = cur.inflight.find((x) => !x.jobId);
    if (!e) {
      if (cur.inflight.length >= WEB_INFLIGHT || !cur.queue.length) break;
      e = await prepare(R, cur.queue.shift()!);
      cur.inflight.push(e);
    }
    try {
      const r = await crawler.start({ url: e.u, limit: e.site ? maxPages() : 1, render: e.render === "always", ...(e.site && R.cfg.depth ? { depth: R.cfg.depth } : {}) }, env.signal);
      e.jobId = r.jobId; e.pollAt = env.now() + pollDelay();
      cur.svcFails = 0;
    } catch (err) {
      if (!(err instanceof CrawlerError)) throw err;
      R.cur.lastCode = err.code;
      if (err.kind === "unauthorized") return { ended: await failRun(R, "web_unauthorized"), progressed };
      if (err.kind === "later") { cur.submitHold = env.now() + laterDelay(err.retryAfterMs); break; }
      if (err.kind === "rejected") { // 다시 보내지 않는다(우리 요청의 문제이거나 사이트가 Content Signals로 막았다)
        console.error("[web] Cloudflare가 요청을 거절했습니다:", err.code, R.sourceId);
        const ended = await conclude(R, e, { type: "unread", reason: "unavailable" });
        progressed = true;
        if (ended) return { ended, progressed };
        continue;
      }
      if (!backoff(R)) return { ended: await failRun(R, "web_unavailable"), progressed };
      break;
    }
  }
  return { progressed };
}
/** 때가 된 작업을 조회한다. 결과는 한 묶음씩 처리한다: 하나를 처리하면 돌아간다 */
async function poll(R: Run, crawler: CrawlerClient): Promise<{ ended?: Ended; progressed: boolean }> {
  const { cur, env } = R;
  for (const e of [...cur.inflight]) {
    if (env.signal?.aborted || (cur.holdUntil ?? 0) > env.now()) break;
    if (!e.jobId || (e.pollAt ?? 0) > env.now()) continue;
    const unread = async () => { const ended = await conclude(R, e, { type: "unread", reason: "unavailable" }); return { ended: ended ?? undefined, progressed: true }; };
    try {
      if (!e.reading) {
        const job = await crawler.getJob(e.jobId, env.signal);
        if (job.status === "running") { e.pollAt = env.now() + pollDelay(); continue; }
        if (job.status === "failed") { cur.lastCode = `job_${job.raw ?? "failed"}`; return again(e) ? { progressed: true } : unread(); }
        e.reading = true;
        if (job.status === "capped" && e.site) cur.capped = true;
      }
      const page = await crawler.getRecords(e.jobId, e.next ?? null, env.signal);
      cur.svcFails = 0;
      if (e.site) {
        const ended = await readSite(R, e, page.records);
        if (ended) return { ended, progressed: true };
        e.next = page.next;
        if (!page.next) {
          drop(R, e);
          // 시작 주소가 결과에 없으면 읽지 못한 것이다
          if (!cur.startSeen && !cur.queue.some((q) => q.k === startKeyOf(R.cfg))) { cur.lastCode ??= `start_not_in_records_${cur.read}`; return { ended: await failRun(R, "web_unavailable"), progressed: true }; }
        }
        return { progressed: true };
      }
      const v = page.records.length ? fromRecord(page.records[0], { startHost: hostOf(R.cfg.url), render: e.render === "always" }) : null;
      if (!v) { cur.lastCode = page.records.length ? "bad_record" : "no_records"; console.error("[web] 확인을 지나지 못한 결과:", R.sourceId); return unread(); }
      return { ended: (await onResult(R, e, v, e.jobId)) ?? undefined, progressed: true };
    } catch (err) {
      if (!(err instanceof CrawlerError)) throw err;
      cur.lastCode = err.code;
      if (err.kind === "unauthorized") return { ended: await failRun(R, "web_unauthorized"), progressed: true };
      if (err.kind === "later") { e.pollAt = env.now() + laterDelay(err.retryAfterMs); continue; }
      if (err.kind === "gone") return again(e) ? { progressed: true } : unread();
      if (err.kind === "rejected") { console.error("[web] Cloudflare가 조회를 거절했습니다:", err.code, R.sourceId); return unread(); }
      if (!backoff(R)) return { ended: await failRun(R, "web_unavailable"), progressed: true };
      break;
    }
  }
  return { progressed: false };
}

async function collectBatch(env: JobEnv, job: JobRow, agentId: VerifiedAgentId, lease: Lease): Promise<BatchResult> {
  const sourceId = job.sourceId;
  if (!sourceId) return { done: true };
  const [row] = await env.db.select({ type: sources.type, config: sources.config, deletedAt: agents.deletedAt }).from(sources)
    .innerJoin(agents, eq(agents.id, sources.agentId)).where(and(eq(sources.id, sourceId), eq(sources.agentId, agentId))).limit(1);
  const cfg = row?.config as WebConfig | undefined;
  if (!row || row.deletedAt || row.type !== "web" || !cfg?.collecting || !cfg.runToken) return { done: true };
  const R: Run = { env, lease, agentId, sourceId, cfg, cur: structuredClone(job.cursor) as Cursor, counts: {} };
  if (R.cur.token !== cfg.runToken) return { done: false, cursor: await initCursor(R) };

  const crawler: CrawlerClient | null = env.crawler ?? crawlerFromEnv();
  if (!crawler) return failRun(R, "web_disabled");
  const sent = await submit(R, crawler);
  if (sent.ended) return sent.ended;
  const got = await poll(R, crawler);
  if (got.ended) return got.ended;

  const { cur } = R;
  if (!cur.queue.length && !cur.inflight.length) return finishRun(R);
  const next: BatchResult = { done: false, cursor: cur, counts: R.counts };
  if (sent.progressed || got.progressed) return next;
  // 할 일이 없으면 가장 이른 때까지 임대를 놓는다
  const now = env.now(), times: number[] = [];
  if ((cur.holdUntil ?? 0) > now) times.push(cur.holdUntil!);
  else {
    for (const e of cur.inflight) if (e.jobId) times.push(e.pollAt ?? now);
    if (cur.inflight.some((e) => !e.jobId) || (cur.queue.length && cur.inflight.length < WEB_INFLIGHT)) times.push(cur.submitHold ?? now);
  }
  const wait = times.length ? Math.min(...times) - now : WEB_POLL_MS;
  return wait > 0 ? { ...next, waitMs: Math.max(wait, WEB_POLL_MIN_MS) } : next;
}
registerJob("web_discover", collectBatch);
registerJob("web_resync", collectBatch);

// ── 안전망 ──────────────────────────────────────
/** 15분 cron: 읽는 중인데 열린 작업이 없는 웹 자료. 작업이 실패로 끝났으면 수집을 실패로 닫고, 넣기가 빠졌으면 다시 넣는다 */
export async function sweepWebSources(env: JobEnv): Promise<{ webClosed: number; webQueued: number }> {
  const out = { webClosed: 0, webQueued: 0 };
  const stuck: (typeof sources.$inferSelect)[] = await env.db.select().from(sources).where(and(
    eq(sources.type, "web"), sql`${sources.config}->>'collecting' = 'true'`, lt(sources.updatedAt, new Date(env.now() - LEASE_MS)),
    sql`not exists (select 1 from ingest_jobs j where j.source_id = ${sources.id} and j.kind in ('web_discover','web_resync') and j.state in ('queued','running'))`,
    sql`exists (select 1 from agents a where a.id = ${sources.agentId} and a.deleted_at is null)`,
  )).orderBy(asc(sources.id)).limit(INGEST_SWEEP_BATCH);
  for (const s of stuck) {
    const [last] = await env.db.select().from(ingestJobs).where(and(eq(ingestJobs.sourceId, s.id), eq(ingestJobs.agentId, s.agentId), inArray(ingestJobs.kind, OPEN_WEB_KINDS))).orderBy(desc(ingestJobs.id)).limit(1);
    if (last?.state === "failed" && last.finishedAt && last.finishedAt >= s.updatedAt) {
      await env.db.transaction(async (tx: any) => {
        const [locked] = await tx.select().from(sources).where(eq(sources.id, s.id)).for("no key update");
        if (locked && (locked.config as WebConfig).runToken === (s.config as WebConfig).runToken && (locked.config as WebConfig).collecting) await closeFailed(tx, s.id, "web_job_failed", at(env));
      });
      out.webClosed++;
    } else { await enqueueWeb(env.db, env.scheduler, s.agentId, s.id, (s.config as WebConfig).runKind ?? "discover", env.now()); out.webQueued++; }
  }
  return out;
}
