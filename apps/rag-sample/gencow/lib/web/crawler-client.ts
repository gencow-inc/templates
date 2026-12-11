/**
 * gencow/lib/web/crawler-client.ts — Cloudflare Browser Rendering `/crawl`의 연동 모듈.
 * **인증과 Cloudflare의 응답 모양은 이 파일 안에서만 쓴다.** 앱은 웹페이지를 직접 가져오지 않는다. 여기의 fetch는 Cloudflare API만 부른다.
 *
 * 쓰는 것(https://developers.cloudflare.com/browser-run/quick-actions/crawl-endpoint/, 2026-11-29 확인. 제품 이름이 Browser Run으로 바뀌었다):
 *  - 작업 만들기 `POST /accounts/{id}/browser-run/crawl` → `{success, result: "<작업 번호>"}`
 *  - 상태와 결과 `GET .../crawl/{작업 번호}?limit=&cursor=` → `{success, result: {status, total, finished, records[], cursor?}}`
 *  - 인증 `Authorization: Bearer <API 토큰>`(`Browser Run - Edit` 권한), 실패 본문 `{success: false, errors: [{code, message}]}`
 * 문서에서 확인하지 못해 가정한 것(실제 키로 확인한다):
 *  - 경로의 이름. 안내 문서는 `browser-run`, API 참조는 옛 이름 `browser-rendering`이다. 옛 경로가 남는지는 문서에 없다.
 *    그래서 `browser-run`을 먼저 부르고, 경로가 없다는 답(404, 코드 7000·7003)이면 `browser-rendering`으로 다시 부른다(`CRAWL_PATHS`).
 *  - 작업 상태 `completed`, `cancelled_due_to_limits`(쪽 상한에 닿음), `errored`, `cancelled_due_to_timeout`, `cancelled_by_user`, `running`.
 *  - 결과의 `cursor`가 없거나 비면 마지막 묶음이다.
 * Cloudflare에는 멱등 키가 없다. 작업 만들기의 응답을 잃으면 작업이 하나 더 생길 수 있다(결과는 같다).
 * 오류에는 종류와 코드만 담는다. 토큰, Cloudflare의 메시지, 읽은 글을 넣지 않는다.
 */
import { WEB_CALL_TIMEOUT_MS, WEB_MAX_BODY_BYTES, WEB_RECORDS_PAGE } from "../../constants";
import { webEnabled } from "../features";
import { env } from "../pure";

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const CRAWL_PATHS = ["browser-run/crawl", "browser-rendering/crawl"] as const;
/** 앞서 답을 받은 경로(프로세스 안에서만 기억한다) */
let knownPath: string | null = null;
/** Cloudflare가 경로가 없다고 답했다(작업이 없다는 답과 같을 수 있어 다른 경로로 한 번 더 묻는다) */
const noRoute = (e: unknown) => e instanceof CrawlerError && (e.code === "http_404" || e.code === "cf_7000" || e.code === "cf_7003");

export type CrawlRequest = {
  url: string;
  /** 읽을 쪽 수의 상한. 한 쪽만 읽으면 1 */
  limit: number;
  /** 브라우저로 그린다(JavaScript 실행). 아니면 HTML만 가져온다 */
  render: boolean;
  /** 시작 쪽에서 링크를 따라갈 깊이의 상한. 없으면 쪽 상한까지. 있으면 사이트맵은 보지 않고 링크만 따라간다 */
  depth?: number;
};
/** 작업의 상태. `capped`: 쪽 상한에 닿아 멈췄다(받은 쪽은 쓸 수 있다) */
export type JobStatus = "running" | "completed" | "capped" | "failed";
/** `raw`: Cloudflare가 준 상태 이름(진단용. 영문 소문자와 `_`만) */
export type CrawlJob = { status: JobStatus; total?: number; finished?: number; raw?: string };
export type CrawlerClient = {
  start(request: CrawlRequest, signal?: AbortSignal): Promise<{ jobId: string }>;
  getJob(jobId: string, signal?: AbortSignal): Promise<CrawlJob>;
  /** 쪽의 결과 묶음. 모양을 확인하지 않은 값이다. 쓰기 전에 `fromRecord`를 지난다. `next`가 null이면 마지막 묶음 */
  getRecords(jobId: string, cursor: string | null, signal?: AbortSignal): Promise<{ records: unknown[]; next: string | null }>;
};

/**
 *  later        할당량, 속도 제한: 기다렸다가 다시
 *  unavailable  접속 실패, 5xx, 알 수 없는 응답: 간격을 늘려 다시
 *  unauthorized 토큰이나 설정의 문제: 수집을 멈춘다
 *  rejected     요청이 틀렸다(우리 코드의 문제, 또는 사이트가 Content Signals로 막음): 다시 보내지 않는다
 *  gone         작업이 없거나 결과가 지워졌다: 새로 읽는다
 */
export type CrawlerErrorKind = "later" | "unavailable" | "unauthorized" | "rejected" | "gone";
export class CrawlerError extends Error {
  constructor(public kind: CrawlerErrorKind, public code: string, public retryAfterMs?: number) { super(`crawler_${kind}:${code}`); this.name = "CrawlerError"; }
}

const byStatus = (s: number): CrawlerErrorKind => (s === 401 || s === 403 ? "unauthorized" : s === 429 ? "later" : s === 400 || s === 422 ? "rejected" : s === 404 || s === 410 ? "gone" : "unavailable");
const JOB_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const ACCOUNT_ID = /^[A-Za-z0-9]{1,64}$/;
const RUNNING = new Set(["running", "queued", "pending"]);
const FAILED = new Set(["errored", "cancelled_due_to_timeout", "cancelled_by_user"]);

function retryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const s = Number(header);
  if (Number.isFinite(s)) return Math.max(s * 1000, 0);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(at - Date.now(), 0);
}
/** 한 묶음의 본문 상한. 쪽마다 HTML이 최대 `WEB_MAX_BODY_BYTES`이고 JSON 이스케이프의 여유를 둔다 */
const MAX_RESPONSE_BYTES = WEB_MAX_BODY_BYTES * WEB_RECORDS_PAGE * 2;
async function readLimited(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw new CrawlerError("rejected", "response_too_large"); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function createCloudflareCrawler(o: { accountId: string; apiToken: string; fetchImpl?: typeof fetch; baseUrl?: string }): CrawlerClient {
  const root = `${(o.baseUrl ?? CLOUDFLARE_API).replace(/\/+$/, "")}/accounts/${encodeURIComponent(o.accountId)}`;
  /** 아는 경로를 먼저, 경로가 없다는 답이면 다음 경로로 */
  async function call(path: string, init: { method: string; body?: string }, signal?: AbortSignal): Promise<any> {
    const order = knownPath ? [knownPath, ...CRAWL_PATHS.filter((p) => p !== knownPath)] : [...CRAWL_PATHS];
    let last: unknown;
    for (const crawl of order) {
      try {
        const r = await callAt(`${root}/${crawl}${path}`, init, signal);
        knownPath = crawl;
        return r;
      } catch (e) {
        if (!noRoute(e)) throw e;
        last = e;
      }
    }
    throw last;
  }
  async function callAt(url: string, init: { method: string; body?: string }, signal?: AbortSignal): Promise<any> {
    if (!ACCOUNT_ID.test(o.accountId) || !o.apiToken) throw new CrawlerError("unauthorized", "config");
    const timeout = AbortSignal.timeout(WEB_CALL_TIMEOUT_MS);
    let res: Response, text: string;
    try {
      res = await (o.fetchImpl ?? fetch)(url, {
        ...init, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Authorization: `Bearer ${o.apiToken}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      });
      text = await readLimited(res, MAX_RESPONSE_BYTES);
    } catch (e) {
      if (e instanceof CrawlerError) throw e;
      throw new CrawlerError("unavailable", "network"); // 원인은 담지 않는다
    }
    let json: any;
    try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
    if (!res.ok || json?.success === false) {
      const first = Array.isArray(json?.errors) ? json.errors[0] : undefined;
      const code = Number.isInteger(first?.code) ? `cf_${first.code}` : `http_${res.status}`;
      if (res.status === 400 || res.status === 422) console.error("[web] Cloudflare 거절 사유:", res.status, String(first?.message ?? "").replace(/[^\p{L}\p{N} .,:;()_\/-]/gu, "").slice(0, 200));
      throw new CrawlerError(byStatus(res.ok ? 400 : res.status), code, retryAfter(res.headers.get("retry-after")));
    }
    if (json === undefined || json === null || typeof json !== "object") throw new CrawlerError("unavailable", "bad_json");
    return json.result;
  }
  const jobPath = (jobId: string, q: Record<string, string>) => `/${encodeURIComponent(jobId)}?${new URLSearchParams(q)}`;
  return {
    async start(request, signal) {
      // HTML로 받아 앱이 글과 제목을 뽑는다. 캐시는 쓰지 않는다(다시 읽기가 옛 글을 받지 않게). 같은 호스트만(하위 도메인과 바깥 링크는 따라가지 않는다)
      const body = {
        url: request.url, limit: request.limit, render: request.render, formats: ["html"],
        ...(request.depth ? { depth: request.depth, source: "links" } : { source: request.limit > 1 ? "all" : "links" }), maxAge: 0,
      };
      const jobId = await call("", { method: "POST", body: JSON.stringify(body) }, signal);
      if (typeof jobId !== "string" || !JOB_ID.test(jobId)) throw new CrawlerError("unavailable", "bad_response");
      return { jobId };
    },
    async getJob(jobId, signal) {
      const r = await call(jobPath(jobId, { limit: "1" }), { method: "GET" }, signal);
      const s = String(r?.status ?? "");
      const status: JobStatus | null = s === "completed" ? "completed" : s === "cancelled_due_to_limits" ? "capped" : FAILED.has(s) ? "failed" : RUNNING.has(s) ? "running" : null;
      if (!status) throw new CrawlerError("unavailable", "bad_response");
      const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined);
      return { status, total: n(r.total), finished: n(r.finished), ...(/^[a-z_]{1,40}$/.test(s) ? { raw: s } : {}) };
    },
    async getRecords(jobId, cursor, signal) {
      const r = await call(jobPath(jobId, { limit: String(WEB_RECORDS_PAGE), ...(cursor ? { cursor } : {}) }), { method: "GET" }, signal);
      if (!Array.isArray(r?.records)) throw new CrawlerError("unavailable", "bad_response");
      const next = r.cursor === undefined || r.cursor === null || r.cursor === "" ? null : String(r.cursor);
      return { records: r.records, next: next && next !== cursor ? next : null };
    },
  };
}

/** 설정이 모두 있고 웹 자료가 켜진 때만. 아니면 null */
export const crawlerFromEnv = (): CrawlerClient | null =>
  (webEnabled() ? createCloudflareCrawler({ accountId: env("CLOUDFLARE_ACCOUNT_ID")!, apiToken: env("CLOUDFLARE_API_TOKEN")! }) : null);

/** 시험에서만: 기억한 경로를 잊는다 */
export const forgetCrawlPath = () => { knownPath = null; };
