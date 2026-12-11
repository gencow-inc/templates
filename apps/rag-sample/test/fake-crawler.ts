/**
 * test/fake-crawler.ts — 가짜 Cloudflare Browser Rendering `/crawl`. 작업 만들기, 상태·결과 조회를 Cloudflare 문서의 모양(2026-11-29)대로 답한다.
 * `fetch`를 흉내 내므로 시험은 실제 연동 모듈(lib/web/crawler-client.ts)을 지난다. 네트워크를 쓰지 않는다. 지어낸 사이트만 쓴다.
 * 사이트 작업은 시작 주소에서 같은 호스트의 링크를 너비 우선으로 따라간다(Cloudflare처럼). 실제 Cloudflare의 순서와 세부는 다를 수 있다.
 */
import { createCloudflareCrawler } from "../gencow/lib/web/crawler-client.ts";
import { hostOf, linksOf } from "../gencow/lib/web/links.ts";

export const CF_API = "https://cf.example.test/client/v4";
export const CF_ACCOUNT = "testaccount123";
export const CF_TOKEN = "test-cloudflare-token-do-not-log";

export type PageSpec = {
  /** 본문 HTML */
  html?: string;
  /** 읽지 못한 까닭(우리 이름). Cloudflare의 쪽 상태·까닭·HTTP 상태로 바꿔 준다 */
  fail?: string;
  finalUrl?: string;
  /** `render: true`일 때 대신 쓰는 모양 */
  always?: PageSpec;
  /** 이 주소에서 시작한 작업이 쪽의 결과 없이 실패한다 */
  job?: "failed";
  /** 결과 대신 이 값을 준다(확인을 지나지 못하는 쪽) */
  raw?: unknown;
};
export type Sent = { url: string; limit: number; render: boolean; body: Record<string, unknown>; auth: string };
type Job = { body: Sent; records: unknown[]; status: string; polls: number };

/** 우리 까닭 → Cloudflare 쪽 결과 */
function failRecord(url: string, reason: string): Record<string, unknown> {
  const http: Record<string, number> = { not_found: 404, forbidden: 403, login: 401, busy: 503, http_error: 500 };
  const outcome: Record<string, string> = { unreachable: "connection_error", timeout: "timeout", too_large: "too_large", not_html: "unsupported_content_type", render_failed: "browser_unavailable" };
  if (reason === "robots") return { url, status: "disallowed", outcome: "robots_disallowed" };
  if (reason === "redirect_other_site") return { url, status: "completed", outcome: "success", html: "<p>x</p>", metadata: { status: 200, url: "https://elsewhere.example.net/" } };
  if (http[reason]) return { url, status: "errored", outcome: "page_error", metadata: { status: http[reason], url } };
  return { url, status: "errored", outcome: outcome[reason] ?? "unclassified_error", ...(outcome[reason] ? {} : { metadata: { url } }) };
}

export function fakeCrawlService() {
  const jobs = new Map<string, Job>();
  let seq = 0;
  const state = {
    site: new Map<string, PageSpec>(),
    sent: [] as Sent[],
    /** 접속 실패 */
    down: false,
    unauthorized: false,
    /** 다음 작업 만들기가 이 상태 코드들을 차례로 받는다 */
    submitErrors: [] as [number, number?][],
    /** 작업이 끝나기 전에 `running`으로 답하는 횟수 */
    runningPolls: 0,
    calls: 0,
    /** 결과 조회가 이 상태 코드를 받는다(한 번) */
    recordsError: null as null | number,
    /** Cloudflare가 실제로 읽은 쪽(작업마다, 읽은 차례대로) */
    read: [] as { url: string; render: boolean }[],
    /** 작업을 만든 뒤에 부른다 */
    onStart: null as null | ((sent: Sent) => void),
    /** 답하는 경로. 없는 경로에는 Cloudflare처럼 "No route"(코드 7000)로 답한다 */
    routes: ["browser-run", "browser-rendering"] as string[],
  };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const error = (status: number, code = 1000, retryAfterSec?: number) => json(status, { success: false, errors: [{ code, message: "cloudflare message with https://secret.example.test" }] }, retryAfterSec !== undefined ? { "retry-after": String(retryAfterSec) } : {});

  /** 한 쪽의 Cloudflare 결과와 따라갈 링크 */
  function readPage(url: string, render: boolean): { record: Record<string, unknown> | unknown; links: string[] } {
    state.read.push({ url, render });
    const found = state.site.get(url) ?? { fail: "not_found" };
    const spec = render && found.always ? found.always : found;
    if (spec.raw !== undefined) return { record: spec.raw, links: [] };
    if (spec.fail) return { record: failRecord(url, spec.fail), links: [] };
    const final = spec.finalUrl ?? url, html = spec.html ?? "";
    return { record: { url, status: "completed", outcome: "success", html, metadata: { status: 200, url: final, title: "" } }, links: linksOf(html, final) };
  }
  /** 사이트 작업: 시작 주소에서 같은 호스트의 링크를 너비 우선으로 따라간다. 시작 주소는 `#` 뒤를 남기고 나머지는 뗀다 */
  function crawl(start: string, limit: number, render: boolean): { records: unknown[]; capped: boolean } {
    const host = hostOf(start), records: unknown[] = [], queue = [start], seen = new Set([start]);
    while (queue.length) {
      if (records.length >= limit) return { records, capped: true };
      const url = queue.shift()!, { record, links } = readPage(url, render);
      records.push(record);
      if (limit === 1) break;
      for (const l of links) if (hostOf(l) === host && !seen.has(l)) { seen.add(l); queue.push(l); }
    }
    return { records, capped: false };
  }

  const fetchImpl = (async (input: any, init: any = {}) => {
    state.calls++;
    if (state.down) throw new TypeError("fetch failed");
    const url = new URL(String(input)), headers = new Headers(init.headers);
    const account = `${new URL(CF_API).pathname}/accounts/${CF_ACCOUNT}/`;
    if (url.origin !== new URL(CF_API).origin || !url.pathname.startsWith(account)) throw new Error(`가짜 Cloudflare가 아닌 주소를 불렀다: ${url.origin}${url.pathname}`);
    const route = state.routes.find((r) => url.pathname.startsWith(`${account}${r}/crawl`));
    if (!route) return error(400, 7000);
    const prefix = `${account}${route}/crawl`;
    if (state.unauthorized || headers.get("authorization") !== `Bearer ${CF_TOKEN}`) return error(401, 10000);
    const rest = url.pathname.slice(prefix.length);
    if (init.method === "POST" && rest === "") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const sent: Sent = { url: String(body.url), limit: Number(body.limit), render: body.render === true, body, auth: headers.get("authorization") ?? "" };
      state.sent.push(sent);
      const planned = state.submitErrors.shift();
      if (planned) return error(planned[0], 2001, planned[1]);
      if (typeof body.url !== "string" || !Number.isInteger(body.limit)) return error(400, 1001);
      const jobId = `cf-${++seq}`;
      const startSpec = state.site.get(sent.url);
      if (startSpec?.job === "failed" || (sent.render && startSpec?.always?.job === "failed")) jobs.set(jobId, { body: sent, records: [], status: "errored", polls: state.runningPolls });
      else {
        const r = crawl(sent.url, sent.limit, sent.render);
        jobs.set(jobId, { body: sent, records: r.records, status: r.capped ? "cancelled_due_to_limits" : "completed", polls: state.runningPolls });
      }
      state.onStart?.(sent);
      return json(200, { success: true, result: jobId });
    }
    const m = /^\/([^/]+)$/.exec(rest), job = m ? jobs.get(decodeURIComponent(m[1])) : undefined;
    if (init.method !== "GET" || !m || !job) return error(404, 1404);
    const limit = Number(url.searchParams.get("limit") ?? "20"), cursor = Number(url.searchParams.get("cursor") ?? "0");
    if (limit === 1 && job.polls > 0) { job.polls--; return json(200, { success: true, result: { id: m[1], status: "running", total: 0, finished: 0, records: [] } }); }
    if (limit > 1 && state.recordsError) { const s = state.recordsError; state.recordsError = null; return error(s); }
    const records = limit === 1 && !url.searchParams.has("cursor") && job.status !== "running" ? job.records.slice(0, 1) : job.records.slice(cursor, cursor + limit);
    const next = cursor + limit < job.records.length ? String(cursor + limit) : undefined;
    return json(200, { success: true, result: { id: m[1], status: job.status, total: job.records.length, finished: job.records.length, records, ...(limit > 1 && next ? { cursor: next } : {}) } });
  }) as typeof fetch;

  return Object.assign(state, {
    fetch: fetchImpl,
    client: createCloudflareCrawler({ accountId: CF_ACCOUNT, apiToken: CF_TOKEN, fetchImpl, baseUrl: CF_API }),
    /** 새로 건 작업들의 시작 주소 */
    urls: () => state.sent.map((s) => s.url),
    /** Cloudflare가 읽은 쪽의 주소 */
    readUrls: () => state.read.map((r) => r.url),
  });
}
export type FakeCrawl = ReturnType<typeof fakeCrawlService>;

/** 본문 최소 글자 수를 넘는 글 */
export const longText = (word: string, n = 12) => Array.from({ length: n }, (_x, i) => `${word}의 ${i + 1}번째 안내 문장입니다. `).join("");
export function htmlPage(title: string, body: string, links: string[] = []) {
  return `<!doctype html><html><head><title>${title}</title></head><body><nav>되풀이되는 메뉴 글</nav><main><h1>${title}</h1><p>${body}</p><ul>${links.map((l) => `<li><a href="${l}">링크</a></li>`).join("")}</ul></main><footer>되풀이되는 꼬리말</footer><script>var hidden = "스크립트 글";</script></body></html>`;
}
