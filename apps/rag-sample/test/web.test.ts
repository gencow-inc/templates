/**
 * J: 웹페이지 자료. 가짜 Cloudflare `/crawl`로 발견 → 고르기 → 색인 → 다시 읽기를 본다. S14, S24.
 * "crawler-interface 4.3"으로 시작하는 시험은 그 표의 "덮어쓰지 않음", "지우지 않음" 줄 하나씩이다. Cloudflare로 바꾼 뒤에도 같은 약속이다.
 * Cloudflare에 없는 것(조건부 요청, 일부만 읽은 결과, 멱등 키, 서비스의 내부 주소 차단)의 시험은 뺐다.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { and, inArray, sql } from "drizzle-orm";
import { LEASE_MS, MAX_AGENT_CHARS, MAX_AGENT_SOURCES, MAX_JOB_FAILURES, WEB_MAX_PAGES, WEB_PAGE_ATTEMPTS } from "../gencow/constants.ts";
import { runJobTick, sweepIngestJobs } from "../gencow/lib/data/system.ts";
import { CrawlerError, createCloudflareCrawler, forgetCrawlPath } from "../gencow/lib/web/crawler-client.ts";
import { cleanRules, linksOf, pageKey, ruledOut, startUrlOf, wildcard } from "../gencow/lib/web/links.ts";
import { fromRecord } from "../gencow/lib/web/verify.ts";
import { core, eq, type Env } from "./harness.ts";
import { searchable, setup as baseSetup, sourceOf, totalChunks } from "./fixtures/sources.ts";
import { CF_ACCOUNT, CF_API, CF_TOKEN, fakeCrawlService, htmlPage, longText, type FakeCrawl, type PageSpec } from "./fake-crawler.ts";

process.env.RAG_WEB_SOURCES = "1";
process.env.CLOUDFLARE_ACCOUNT_ID = CF_ACCOUNT;
process.env.CLOUDFLARE_API_TOKEN = CF_TOKEN;

const ROOT = "https://site.example.com/help";
const U = (name: string) => `${ROOT}/${name}`;
/** 시작 쪽과 그 아래 쪽들 */
function putSite(svc: FakeCrawl, names: string[] = ["a", "b", "c"]) {
  svc.site.set(ROOT, { html: htmlPage("도움말", longText("도움말"), names.map(U)) });
  for (const n of names) svc.site.set(U(n), { html: htmlPage(`${n} 안내`, longText(`${n}쪽`)) });
}
const page = (name: string, word = `${name}쪽`, links: string[] = [], extra: PageSpec = {}): PageSpec => ({ html: htmlPage(`${name} 안내`, longText(word), links), ...extra });
const record = (url: string, o: Record<string, unknown> = {}) => ({ url, status: "completed", outcome: "success", html: htmlPage("x", longText("x")), metadata: { status: 200, url, title: "" }, ...o });

async function setup() {
  const base = await baseSetup(), svc = fakeCrawlService();
  (base.e.ctx as any).crawler = svc.client; base.e.ctx.anon.crawler = svc.client;
  return { ...base, svc, ai: base.e.ai };
}
type S = Awaited<ReturnType<typeof setup>>;
/** 열린 작업이 없어질 때까지 돈다. 기다림은 시계를 앞당긴다 */
async function work(e: Env) {
  for (let i = 0; i < 3000; i++) {
    const open = await e.ctx.system.select().from(core.ingestJobs).where(and(inArray(core.ingestJobs.state, ["queued", "running"])));
    if (!open.length) { e.ctx.queue.length = 0; return; }
    const next = Math.min(...open.map((j: any) => j.nextRunAt.getTime())), now = e.ctx.now();
    if (next > now) e.ctx.state.clock += next - now + 5;
    await runJobTick(e.ctx.anon, {});
  }
  throw new Error("작업이 끝나지 않는다");
}
const options = (o: Record<string, unknown> = {}) => ({ mode: "crawl", url: ROOT, include: [], exclude: [], includeQuery: false, render: "auto", ...o });
async function discover(s: S, o: Record<string, unknown> = {}): Promise<number> {
  const r = await s.e.run(s.owner, "web_discover", { agentId: s.agentId, ...options(o) });
  await work(s.e);
  return r.sourceId;
}
const view = (s: S, sourceId: number, tab = "ok", extra: Record<string, unknown> = {}) => s.e.run(s.owner, "web_pages", { agentId: s.agentId, sourceId, tab, ...extra });
const select = async (s: S, sourceId: number, include: number[] = [], exclude: number[] = []) => { await s.e.run(s.owner, "web_select", { agentId: s.agentId, sourceId, include, exclude }); await work(s.e); };
const resync = async (s: S, sourceId: number) => { await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId }); await work(s.e); };
const confirm = async (s: S, sourceId: number, apply: boolean) => { await s.e.run(s.owner, "web_resync_confirm", { agentId: s.agentId, sourceId, apply }); await work(s.e); };
/** 발견하고 모두 골라 색인까지 끝낸 자료 */
async function indexed(s: S, o: Record<string, unknown> = {}) {
  const id = await discover(s, o);
  await select(s, id);
  assert.equal((await sourceOf(s.e, id)).status, "ready");
  s.svc.sent = []; s.svc.read = []; s.ai.reset();
  return id;
}
const rowsOf = async (s: S, sourceId: number) => (await s.e.ctx.system.select().from(core.documents).where(eq(core.documents.sourceId, sourceId))) as (typeof core.documents.$inferSelect)[];
const rowOf = async (s: S, sourceId: number, url: string) => (await rowsOf(s, sourceId)).find((d) => (d.fetchMeta as any).req === url)!;
/** 덮어쓰기·삭제를 견주는 모습: 쪽의 글, 상태, 저장한 링크, 주소 */
const snapshot = async (s: S, sourceId: number) => (await rowsOf(s, sourceId)).sort((a, b) => a.id - b.id)
  .map((d) => ({ id: d.id, url: d.url, title: d.title, content: d.content, hash: d.contentHash, status: d.status, state: d.fetchState, links: (d.fetchMeta as any).links }));
const answersWith = async (s: S, word: string) => (await searchable(s.e, s.agentId)).some((t) => t.includes(word));
const jobsFor = async (s: S, sourceId: number) => s.e.ctx.system.select().from(core.ingestJobs).where(eq(core.ingestJobs.sourceId, sourceId));
/** 수집 하나를 결과를 적는 데까지 돌린 뒤, 진행 위치를 결과를 받기 전으로 되돌린다(저장하지 못하고 끊긴 때) */
async function loseCursorAfterRecords(s: S, sourceId: number) {
  await runJobTick(s.e.ctx.anon, {}, { maxBatches: 2 }); // 시작, 작업 걸기
  const [job] = (await jobsFor(s, sourceId)).filter((j: any) => j.kind.startsWith("web_") && j.state !== "done");
  const saved = job.cursor;
  s.e.ctx.state.clock += 5_000;
  await runJobTick(s.e.ctx.anon, {}, { maxBatches: 1 }); // 결과를 적는다
  await s.e.ctx.system.update(core.ingestJobs).set({ cursor: saved, nextRunAt: new Date(s.e.ctx.now()) }).where(eq(core.ingestJobs.id, job.id));
  await work(s.e);
}

// ── 순수 함수 ───────────────────────────────────
test("포함·제외 규칙은 `*` 하나의 문법이고 제외가 우선이다. 주소 열쇠는 utm_, 끝의 /, 스킴, 질의(옵션)를 다룬다", () => {
  const at = (p: string) => `https://a.example.com${p}`;
  const out = (p: string, inc: string[], exc: string[] = []) => ruledOut(at(p), cleanRules(inc), cleanRules(exc));
  assert.equal(out("/help/a", ["/help/*"]), false);
  assert.equal(out("/blog/a", ["/help/*"]), true);
  assert.equal(out("/x/print", [], ["*/print"]), true);
  assert.equal(out("/x/print/", [], ["*/print"]), true);
  assert.equal(out("/2026-event-sale", [], ["*event*"]), true);
  assert.equal(out("/help", ["/help"]), false);
  assert.equal(out("/help/a", ["/help"]), true);
  assert.equal(out("/help/event/1", ["/help/*"], ["/help/event/*"]), true, "제외가 우선");
  assert.equal(out("/anything", [], []), false, "포함이 비면 모두");
  assert.equal(out("/%EB%8F%84%EC%9B%80%EB%A7%90/a", ["/도움말/*"]), false, "한글 경로");
  assert.equal(out("/a.b", ["/a?b"]), true, "정규식으로 읽지 않는다");
  assert.deepEqual(cleanRules(["help/*", " ", "https://a.example.com/x/*", "*end", "help/*"]), ["/help/*", "/x/*", "*end"]);
  assert.equal(wildcard("*a*a*a*a*a*a*a*b", "a".repeat(20_000)), false);
  assert.equal(pageKey("http://A.example.com/x/?utm_source=1", false), pageKey("https://a.example.com/x", false));
  assert.equal(pageKey("https://a.example.com/x?id=1", false), pageKey("https://a.example.com/x?id=2", false));
  assert.notEqual(pageKey("https://a.example.com/x?id=1", true), pageKey("https://a.example.com/x?id=2", true));
  assert.equal(pageKey("https://a.example.com/x?id=1&utm_medium=m", true), pageKey("https://a.example.com/x?id=1", true));
  assert.deepEqual(linksOf(`<a href="/a#sec">1</a><a href='b?utm_source=x&k=%20v'>2</a><a href="mailto:x@a.example.com">m</a><a href="javascript:void(0)">j</a><a href="/f.pdf">f</a><a href="https://u:p@a.example.com/c">c</a><a href="https://a.example.com:8443/d">d</a><!-- <a href="/z">z</a> -->`, at("/dir/page")),
    [at("/a"), at("/dir/b?k=%20v")]);
});

test("시작 주소의 형식만 확인한다: http·https, 계정 정보 없음, 기본 포트. 내부 주소에 닿는지는 Cloudflare의 일이다", () => {
  for (const bad of ["ftp://a.example.com", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@a.example.com", "https://a.example.com:8443/x", "a.example.com:8080", "", "  ", "https://", "a b"]) assert.equal(startUrlOf(bad), null, bad);
  assert.equal(startUrlOf("a.example.com/help"), "https://a.example.com/help");
  assert.equal(startUrlOf("https://a.example.com/app#/guide"), "https://a.example.com/app#/guide");
  assert.equal(startUrlOf("http://127.0.0.1/"), "http://127.0.0.1/");
});

test("결과의 확인: 모양, 같은 호스트, https에서 내려가지 않음, 크기. Cloudflare의 쪽 상태·까닭·HTTP 상태를 우리 까닭으로 바꾼다", () => {
  const want = { startHost: "a.example.com", render: false };
  const X = "https://a.example.com/x";
  const rec = (o: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({ url: X, status: "completed", outcome: "success", html: "<p>b</p>", metadata: { status: 200, url: X, title: "", ...meta }, ...o });
  assert.deepEqual(fromRecord(rec({}, { lastModified: "Tue, 01 Dec 2026 00:00:00 GMT" }), want), { url: X, outcome: { kind: "ok", url: X, body: "<p>b</p>", html: true, rendered: false, lastModified: "Tue, 01 Dec 2026 00:00:00 GMT" } });
  assert.equal((fromRecord(rec({}, {}), { ...want, render: true })!.outcome as any).rendered, true);
  assert.equal(fromRecord(rec({ url: "http://a.example.com/x" }), want)!.outcome.kind, "ok", "http에서 https로 올라간 것은 같다");
  for (const [name, bad] of Object.entries({
    "다른 호스트의 쪽": rec({ url: "https://evil.example.net/x" }), "아래 호스트의 쪽": rec({ url: "https://sub.a.example.com/x" }), "계정": rec({ url: "https://u:p@a.example.com/x" }),
    "내려감": rec({}, { url: "http://a.example.com/x" }), "모르는 쪽 상태": rec({ status: "maybe" }), "글": "ok", "빈 값": null, "주소 없음": rec({ url: 1 }),
  })) assert.equal(fromRecord(bad, want), null, name);
  const reason = (r: unknown) => { const o = fromRecord(r, want)!.outcome as any; return o.kind === "fail" ? [o.reason, o.known] : [o.kind]; };
  const cases: [string, unknown, unknown[]][] = [
    ["다른 사이트로 넘어감", rec({}, { url: "https://other.example.net/" }), ["redirect_other_site", true]],
    ["큰 본문", rec({ html: "가".repeat(3_000_000) }), ["too_large", true]],
    ["본문 없음", rec({ html: null }), ["unknown", false]],
    ["404", rec({}, { status: 404 }), ["not_found", true]],
    ["410", rec({ status: "errored", outcome: "page_error" }, { status: 410 }), ["not_found", true]],
    ["401", rec({}, { status: 401 }), ["login", true]],
    ["403", rec({}, { status: 403 }), ["forbidden", true]],
    ["429", rec({}, { status: 429 }), ["busy", true]],
    ["500", rec({ status: "errored", outcome: "page_error" }, { status: 500 }), ["http_error", true]],
    ["robots", { url: X, status: "disallowed" }, ["robots", true]],
    ["Content Signals", { url: X, status: "errored", outcome: "content_use_disallowed" }, ["robots", true]],
    ["접속 실패", { url: X, status: "errored", outcome: "connection_error" }, ["unreachable", true]],
    ["시간 초과", { url: X, status: "errored", outcome: "timeout" }, ["timeout", true]],
    ["웹페이지 아님", { url: X, status: "errored", outcome: "unsupported_content_type" }, ["not_html", true]],
    ["브라우저", { url: X, status: "errored", outcome: "browser_unavailable" }, ["render_failed", true]],
    ["모르는 까닭", { url: X, status: "errored", outcome: "brand_new" }, ["unknown", false]],
    ["건너뜀", { url: X, status: "skipped" }, ["skip"]],
    ["아직", { url: X, status: "queued" }, ["skip"]],
  ];
  for (const [name, r, out] of cases) assert.deepEqual(reason(r), out, name);
});

test("연동 모듈: Cloudflare 오류를 종류로 나누고 오류에 토큰과 Cloudflare의 글을 담지 않는다. 설정이 틀리면 부르지 않는다", async () => {
  const svc = fakeCrawlService();
  const req = { url: ROOT, limit: 1, render: false };
  const kinds: [number, string, number?][] = [[429, "later", 5], [429, "later"], [503, "unavailable"], [500, "unavailable"], [400, "rejected"], [422, "rejected"], [401, "unauthorized"], [403, "unauthorized"], [404, "gone"]];
  for (const [status, kind, sec] of kinds) {
    svc.submitErrors.push([status, sec]);
    const e = await svc.client.start(req).then(() => null, (x) => x as CrawlerError);
    assert.deepEqual([e?.kind, e?.code, e?.retryAfterMs], [kind, "cf_2001", sec === undefined ? undefined : sec * 1000], String(status));
    assert.ok(!`${e!.message}${e!.stack}${JSON.stringify(e)}`.includes(CF_TOKEN) && !`${e!.message}${JSON.stringify(e)}`.includes("secret.example"), String(status));
  }
  await assert.rejects(svc.client.getJob("cf-404"), (e: any) => e.kind === "gone");
  svc.down = true;
  await assert.rejects(svc.client.start(req), (e: any) => e.kind === "unavailable" && e.code === "network" && !e.message.includes(CF_TOKEN));
  let called = 0;
  const counting = (async () => { called++; return new Response("{}"); }) as any;
  for (const o of [{ accountId: "../x", apiToken: CF_TOKEN }, { accountId: CF_ACCOUNT, apiToken: "" }])
    await assert.rejects(createCloudflareCrawler({ ...o, fetchImpl: counting, baseUrl: CF_API }).start(req), (e: any) => e.kind === "unauthorized");
  assert.equal(called, 0);
  const odd = (body: unknown) => createCloudflareCrawler({ accountId: CF_ACCOUNT, apiToken: CF_TOKEN, baseUrl: CF_API, fetchImpl: (async () => new Response(JSON.stringify(body))) as any });
  await assert.rejects(odd({ success: true, result: "../../x" }).start(req), (e: any) => e.kind === "unavailable" && e.code === "bad_response");
  await assert.rejects(odd({ success: false, errors: [{ code: 7, message: "m" }] }).start(req), (e: any) => e.kind === "rejected" && e.code === "cf_7");
  await assert.rejects(odd({ success: true, result: { status: "dancing" } }).getJob("j1"), (e: any) => e.kind === "unavailable");
  assert.deepEqual(await odd({ success: true, result: { status: "cancelled_due_to_limits", total: 3, finished: 3 } }).getJob("j1"), { status: "capped", total: 3, finished: 3, raw: "cancelled_due_to_limits" });
  assert.deepEqual(await odd({ success: true, result: { records: [1], cursor: "" } }).getRecords("j1", null), { records: [1], next: null });
});

test("경로: 새 이름 `browser-run`을 먼저 부르고, 경로가 없다고 하면 옛 이름 `browser-rendering`으로 부른 뒤 그 경로를 기억한다", async () => {
  forgetCrawlPath();
  try {
    const svc = fakeCrawlService(), seen: string[] = [];
    svc.routes = ["browser-rendering"];
    const client = createCloudflareCrawler({ accountId: CF_ACCOUNT, apiToken: CF_TOKEN, baseUrl: CF_API, fetchImpl: ((u: any, i: any) => { seen.push(new URL(String(u)).pathname.split("/")[5]); return svc.fetch(u, i); }) as any });
    svc.site.set(ROOT, { html: htmlPage("시작", longText("시작")) });
    const { jobId } = await client.start({ url: ROOT, limit: 1, render: false });
    assert.equal((await client.getJob(jobId)).status, "completed");
    assert.deepEqual(seen, ["browser-run", "browser-rendering", "browser-rendering"]);
    svc.routes = [];
    await assert.rejects(client.getJob(jobId), (e: any) => e.code === "cf_7000", "둘 다 없으면 그 오류를 낸다");
  } finally { forgetCrawlPath(); }
});

// ── 발견과 고르기 ────────────────────────────────
test("발견은 글·상태·링크를 저장하고 임베딩하지 않는다. 고른 쪽만 색인하고 안 고른 쪽의 글은 지운다", async () => {
  const s = await setup();
  putSite(s.svc);
  s.svc.site.set(ROOT, { html: htmlPage("도움말", longText("도움말"), [U("a"), U("b"), U("c"), "https://other.example.net/x", U("a") + "#part", U("a") + "?utm_source=m", U("login")]) });
  s.svc.site.set(U("login"), { fail: "login" });
  const started = await s.e.run(s.owner, "web_discover", { agentId: s.agentId, ...options() });
  let v = await view(s, started.sourceId);
  assert.deepEqual([v.progress.status, v.progress.discovering, v.items.length, v.tabs.ok], ["queued", true, 0, 0], "적용 전의 줄은 보이지 않는다");
  assert.equal(await s.e.fail(s.owner, "web_resync", { agentId: s.agentId, sourceId: started.sourceId }), "SOURCE_BUSY");
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: started.sourceId, include: [], exclude: [] }), "SOURCE_BUSY");
  s.svc.runningPolls = 2;
  await work(s.e);
  const id = started.sourceId;
  assert.deepEqual([(await sourceOf(s.e, id)).status, s.ai.embedCalls.length, await totalChunks(s.e)], ["review", 0, 0]);
  assert.deepEqual(s.svc.urls(), [ROOT], "사이트 작업 하나");
  v = await view(s, id);
  assert.deepEqual(v.tabs, { ok: 4, failed: 1, excluded: 0 });
  assert.deepEqual(v.items.map((x: any) => [x.url, x.fetchState, x.selected, x.selectable, x.partial]), [ROOT, U("a"), U("b"), U("c")].map((u) => [u, "ok", true, true, false]));
  assert.ok(v.items.every((x: any) => x.charCount >= 200 && x.stateText));
  assert.equal(v.selectedChars, v.items.reduce((n: number, x: any) => n + x.charCount, 0));
  assert.deepEqual([v.limits, v.pageSize, v.total, v.confirm, v.progress.discovering, v.progress.read, v.progress.found, v.progress.capped, v.progress.error], [{ chars: MAX_AGENT_CHARS, used: 0 }, 200, 4, null, false, 5, 5, false, null]);
  assert.ok(v.lastSyncedAt);
  assert.deepEqual(v.config, { mode: "crawl", url: ROOT, include: [], exclude: [], includeQuery: false, render: "auto", depth: null });
  const failed = await view(s, id, "failed");
  assert.deepEqual(failed.items.map((x: any) => [x.url, x.fetchState, x.selected, x.selectable]), [[U("login"), "login", false, false]]);
  assert.match(failed.items[0].stateText, /로그인/);
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [failed.items[0].documentId], exclude: [] }), "VALIDATION_FAILED");
  const a = await rowOf(s, id, U("a"));
  assert.ok(a.content!.includes("a쪽의 1번째"));
  assert.ok(!/메뉴 글|꼬리말|스크립트 글/.test(a.content!));
  assert.equal((await view(s, id, "ok", { q: "/help/b" })).total, 1);
  let item = (await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0];
  assert.deepEqual([item.status, item.title, item.detail.pages, item.detail.found, item.detail.failed, item.detail.excluded, item.charCount], ["review", "site.example.com/help", 4, 5, 1, 0, 0]);

  const b = v.items.find((x: any) => x.url === U("b")).documentId, c = v.items.find((x: any) => x.url === U("c")).documentId;
  await select(s, id, [], [b, c]);
  assert.equal((await sourceOf(s.e, id)).status, "ready");
  assert.deepEqual([await answersWith(s, "a쪽"), await answersWith(s, "b쪽"), await answersWith(s, "c쪽"), await answersWith(s, "도움말의")], [true, false, false, true]);
  for (const url of [U("b"), U("c")]) { const d = await rowOf(s, id, url); assert.deepEqual([d.content, d.contentHash, d.charCount, d.fetchState, d.status], [null, null, 0, "excluded", "skipped"]); }
  const ex = await view(s, id, "excluded");
  assert.deepEqual(ex.items.map((x: any) => [x.stateText, x.selected, x.selectable, x.charCount > 0]), [["직접 뺐습니다", false, true, true], ["직접 뺐습니다", false, true, true]]);
  item = (await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0];
  assert.deepEqual([item.detail.pages, item.detail.excluded], [2, 2]);
  assert.equal(item.charCount, (await view(s, id)).limits.used);
  const got = await s.e.run(s.owner, "source_get", { agentId: s.agentId, sourceId: id });
  assert.equal(got.documents.find((d: any) => d.url === U("a")).url, U("a"));
});

test("결과에 같은 쪽이 두 번 오면 처음 것만 쓰고, 다른 호스트의 쪽이나 모양이 틀린 쪽은 쓰지 않는다", async () => {
  const s = await setup();
  putSite(s.svc, ["a", "b", "c"]);
  s.svc.site.set(U("b"), { raw: record(U("a"), { html: htmlPage("가짜", longText("가짜 a")) }) });
  s.svc.site.set(U("c"), { raw: record("https://other.example.net/x", { html: htmlPage("남", longText("남의 글")) }) });
  const id = await discover(s);
  assert.deepEqual((await rowsOf(s, id)).map((d) => d.url).sort(), [ROOT, U("a")].sort());
  assert.ok((await rowsOf(s, id)).every((d) => !/가짜 a|남의 글/.test(d.content ?? "")));
});

test("빼면 바로 검색에서 빠지고, 다시 넣으면 그 쪽만 한 쪽 작업으로 읽어 색인한다", async () => {
  const s = await setup();
  putSite(s.svc, ["a", "b"]);
  const id = await discover(s);
  await select(s, id);
  const a = (await rowOf(s, id, U("a"))).id;
  await s.e.run(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [], exclude: [a] });
  assert.equal(await answersWith(s, "a쪽"), false, "작업을 기다리지 않고 빠진다");
  await work(s.e);
  s.svc.sent = [];
  await s.e.run(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [a], exclude: [] });
  assert.equal((await view(s, id)).items.find((x: any) => x.documentId === a).stateText, "다시 읽는 중입니다");
  await work(s.e);
  assert.deepEqual(s.svc.sent.map((x) => [x.url, x.limit]), [[U("a"), 1]], "그 쪽만 읽는다");
  assert.equal(await answersWith(s, "a쪽"), true);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await rowsOf(s, id)).length], ["ready", 3]);
});

test("다시 넣은 쪽을 읽지 못하면 못 읽음에 보이고, 다시 시도하면 읽는다", async () => {
  const s = await setup();
  putSite(s.svc, ["a"]);
  const id = await indexed(s), a = (await rowOf(s, id, U("a"))).id;
  await select(s, id, [], [a]);
  s.svc.down = true;
  await select(s, id, [a], []);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await sourceOf(s.e, id)).error], ["failed", "web_unavailable"]);
  assert.deepEqual((await view(s, id, "failed")).items.map((x: any) => [x.documentId, x.selected]), [[a, true]]);
  assert.equal(await answersWith(s, "도움말의"), true);
  s.svc.down = false;
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.deepEqual([(await sourceOf(s.e, id)).status, await answersWith(s, "a쪽")], ["ready", true]);
});

test("한 쪽 방식: 링크를 따라가지 않고, 넣은 주소의 # 뒤를 남긴다. 보내는 값은 Cloudflare 문서대로다", async () => {
  const s = await setup();
  const url = "https://site.example.com/app#/guide";
  s.svc.site.set(url, { html: htmlPage("앱 안내", longText("앱"), [U("a")]) });
  const id = await discover(s, { mode: "page", url });
  assert.deepEqual(s.svc.sent.map((x) => x.body), [{ url, limit: 1, render: false, formats: ["html"], source: "links", maxAge: 0 }]);
  assert.equal(s.svc.sent[0].auth, `Bearer ${CF_TOKEN}`);
  assert.deepEqual([s.svc.readUrls(), (await rowsOf(s, id)).length], [[url], 1]);
});

test("링크 따라가기는 사이트 작업 하나로 읽고, 결과를 여러 묶음으로 받는다. 보내는 값은 Cloudflare 문서대로다", async () => {
  const s = await setup();
  putSite(s.svc, Array.from({ length: 24 }, (_x, i) => `p${i}`));
  s.svc.runningPolls = 1;
  const id = await discover(s);
  assert.deepEqual(s.svc.sent.map((x) => x.body), [{ url: ROOT, limit: WEB_MAX_PAGES, render: false, formats: ["html"], source: "all", maxAge: 0 }]);
  assert.equal((await view(s, id)).tabs.ok, 25);
});

test("넣을·뺄 경로: 걸러진 주소는 글을 저장하지 않고 뺌에 보인다. 걸러진 쪽 아래의 쪽은 규칙에 맞으면 읽는다. 시작 주소는 규칙과 상관없다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, page("시작", "시작", [U("a"), U("event/1"), "https://site.example.com/blog/x"]));
  s.svc.site.set(U("a"), page("a"));
  s.svc.site.set(U("event/1"), page("event", "행사", [U("hidden")]));
  s.svc.site.set(U("hidden"), page("hidden", "숨은 쪽"));
  s.svc.site.set("https://site.example.com/blog/x", page("blog", "블로그"));
  const id = await discover(s, { include: ["/help/*"], exclude: ["/help/event/*"] });
  const ex = await view(s, id, "excluded");
  assert.deepEqual(ex.items.map((x: any) => [x.url, x.fetchState, x.selectable]).sort(), [["https://site.example.com/blog/x", "excluded", false], [U("event/1"), "excluded", false]]);
  assert.ok(ex.items.every((x: any) => /규칙/.test(x.stateText)));
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [ex.items[0].documentId], exclude: [] }), "VALIDATION_FAILED");
  // 규칙은 앱이 본다. Cloudflare는 걸러진 쪽의 링크도 따라간다
  assert.deepEqual((await view(s, id)).items.map((x: any) => x.url).sort(), [ROOT, U("a"), U("hidden")].sort());
  assert.ok((await rowsOf(s, id)).every((d) => !/행사|블로그/.test(d.content ?? "")));
});

test("질의 문자열은 기본으로 같은 쪽이고, 옵션을 켜면 따로 본다", async () => {
  for (const [includeQuery, pages] of [[false, 2], [true, 3]] as const) {
    const s = await setup();
    s.svc.site.set(ROOT, page("시작", "시작", [U("list?p=1"), U("list?p=2"), U("list?p=1&utm_campaign=x")]));
    s.svc.site.set(U("list?p=1"), page("1")); s.svc.site.set(U("list?p=2"), page("2"));
    const id = await discover(s, { includeQuery });
    assert.equal((await view(s, id)).tabs.ok, pages, String(includeQuery));
  }
});

test(`쪽 상한 ${WEB_MAX_PAGES}에 닿으면 멈추고 알린다`, async () => {
  const s = await setup();
  const names = Array.from({ length: WEB_MAX_PAGES + 20 }, (_x, i) => `p${i}`);
  putSite(s.svc, names);
  const id = await discover(s);
  const v = await view(s, id);
  assert.deepEqual([s.svc.sent.length, s.svc.read.length, v.progress.capped, v.progress.found, v.tabs.ok], [1, WEB_MAX_PAGES, true, WEB_MAX_PAGES, WEB_MAX_PAGES]);
  assert.equal((await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0].detail.capped, true);
});

test("설치가 `RAG_WEB_MAX_PAGES`로 쪽 상한을 줄이면 사이트 작업의 `limit`과 상한 표시가 그 값을 따른다(Cloudflare 무료 요금제는 100쪽)", async () => {
  process.env.RAG_WEB_MAX_PAGES = "30";
  try {
    const s = await setup();
    putSite(s.svc, Array.from({ length: 40 }, (_x, i) => `p${i}`));
    const id = await discover(s);
    const v = await view(s, id);
    assert.deepEqual([s.svc.sent.map((x) => x.limit), v.progress.capped, v.tabs.ok], [[30], true, 30]);
    process.env.RAG_WEB_MAX_PAGES = "5000";
    const t = await setup();
    putSite(t.svc, ["a"]);
    await discover(t);
    assert.deepEqual(t.svc.sent.map((x) => x.limit), [WEB_MAX_PAGES], "더 크게는 못 한다");
  } finally { delete process.env.RAG_WEB_MAX_PAGES; }
});

test("읽는 방식: auto는 글이 적은 쪽만 브라우저로 한 번 더 읽고, 그래도 적으면 읽을 글 없음. always는 사이트 작업부터 브라우저로 읽는다", async () => {
  const s = await setup();
  const shell = htmlPage("껍데기", "불러오는 중");
  s.svc.site.set(ROOT, page("시작", "시작", [U("js"), U("empty")]));
  s.svc.site.set(U("js"), { html: shell, always: page("js", "그린 본문") });
  s.svc.site.set(U("empty"), { html: shell });
  const id = await discover(s);
  const jobs = () => s.svc.sent.map((x) => [x.url, x.limit, x.render]);
  assert.deepEqual(jobs(), [[ROOT, WEB_MAX_PAGES, false], [U("js"), 1, true], [U("empty"), 1, true]]);
  assert.equal(((await rowOf(s, id, U("js"))).fetchMeta as any).method, "always");
  assert.equal(await s.e.run(s.owner, "web_pages", { agentId: s.agentId, sourceId: id, tab: "ok", q: "js" }).then((v: any) => v.total), 1);
  assert.deepEqual((await view(s, id, "failed")).items.map((x: any) => [x.url, x.fetchState, x.stateText]), [[U("empty"), "no_text", "읽을 글이 없습니다"]]);
  await select(s, id);
  s.svc.sent = [];
  await resync(s, id);
  assert.deepEqual(jobs(), [[ROOT, WEB_MAX_PAGES, false], [U("js"), 1, true], [U("empty"), 1, true]]);
  assert.equal(await answersWith(s, "그린 본문"), true);

  const t = await setup();
  putSite(t.svc, ["a"]);
  await discover(t, { render: "always" });
  assert.deepEqual(t.svc.sent.map((x) => x.render), [true]);
});

// ── 입력, 설정, 권한 ─────────────────────────────
test("웹이 꺼진 설치는 WEB_DISABLED, 형식이 틀린 주소는 까닭 없는 URL_NOT_ALLOWED다. Cloudflare를 부르지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const input = { agentId: s.agentId, ...options() };
  for (const url of ["ftp://site.example.com", "https://id:pw@site.example.com", "https://site.example.com:81", "file:///etc/hosts"]) {
    const actor = await s.e.actor(s.owner);
    const { runAction, errorBody } = await import("../gencow/actions/runner.ts");
    const body = await s.e.asUser(s.owner, async (c) => runAction(c, actor, "web_discover", { ...input, url }).then(() => null, (err) => errorBody(err)));
    assert.deepEqual([body!.error.code, (body!.error as any).details], ["URL_NOT_ALLOWED", undefined], url);
    assert.ok(!body!.error.message.includes("포트"), url);
  }
  const id = await indexed(s);
  const before = s.svc.calls;
  for (const off of ["RAG_WEB_SOURCES", "CLOUDFLARE_API_TOKEN"]) {
    const kept = process.env[off];
    delete process.env[off];
    try {
      for (const [name, extra] of [["web_discover", input], ["web_resync", { agentId: s.agentId, sourceId: id }], ["web_resync_confirm", { agentId: s.agentId, sourceId: id, apply: true }]] as const)
        assert.equal(await s.e.fail(s.owner, name, extra), "WEB_DISABLED", `${off} ${name}`);
      assert.equal((await view(s, id)).tabs.ok, 4, "읽은 것은 그대로 보인다");
    } finally { process.env[off] = kept; }
  }
  delete process.env.RAG_WEB_SOURCES;
  try {
    const a = (await rowOf(s, id, U("a"))).id;
    await select(s, id, [], [a]);
    assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [a], exclude: [] }), "WEB_DISABLED", "새로 읽어야 넣을 수 있다");
    assert.equal((await rowOf(s, id, U("a"))).fetchState, "excluded");
  } finally { process.env.RAG_WEB_SOURCES = "1"; }
  assert.equal(s.svc.calls, before);
});

test("S14: 시작 주소에 닿지 못하면(내부 주소 등) 수집이 실패하고 아무것도 색인하지 않는다. Cloudflare의 까닭 이름을 보이지 않는다", async () => {
  for (const [reason, outcome] of [["unreachable", "connection_error"], ["robots", "robots_disallowed"]]) {
    const s = await setup();
    s.svc.site.set("http://127.0.0.1/", { fail: reason });
    const id = await discover(s, { url: "http://127.0.0.1/" });
    const src = await sourceOf(s.e, id), v = await view(s, id, "failed");
    assert.deepEqual([src.status, src.error], ["failed", `web_${reason}`], reason);
    assert.deepEqual(v.items.map((x: any) => [x.fetchState, x.selectable]), [[reason, false]]);
    assert.ok(!JSON.stringify([v, await s.e.run(s.owner, "source_list", { agentId: s.agentId })]).includes(outcome), reason);
    assert.equal(await totalChunks(s.e), 0);
  }
});

test("시작 주소가 다른 사이트로 넘어가면 수집이 실패하고 최종 주소를 넣으라고 알린다. 다시 시도하면 새로 읽는다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, { fail: "redirect_other_site" });
  const id = await discover(s);
  const v = await view(s, id);
  assert.deepEqual([v.progress.status, v.progress.error, v.tabs.failed], ["failed", "web_redirect_other_site", 1]);
  assert.match(v.progress.errorText, /최종 주소/);
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [], exclude: [] }), "VALIDATION_FAILED");
  putSite(s.svc);
  s.svc.sent = [];
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.deepEqual([s.svc.urls(), (await sourceOf(s.e, id)).status, (await view(s, id)).tabs], [[ROOT], "review", { ok: 4, failed: 0, excluded: 0 }]);
});

test("다른 에이전트의 번호로는 웹 자료를 볼 수도 고칠 수도 없다. 웹이 아닌 자료에는 쓰지 않는다. 일반 사용자는 쓸 수 없다", async () => {
  const s = await setup();
  putSite(s.svc, ["a"]);
  const id = await indexed(s);
  const other = (await s.e.run(s.owner, "agent_create", { name: "다른", template: "blank" })).agentId;
  const text = (await s.e.run(s.owner, "source_save_text", { agentId: s.agentId, title: "글", body: "본문" })).sourceId;
  await work(s.e);
  for (const target of [{ agentId: other, sourceId: id }, { agentId: s.agentId, sourceId: text }]) {
    assert.equal(await s.e.fail(s.owner, "web_pages", { ...target, tab: "ok" }), "NOT_FOUND");
    assert.equal(await s.e.fail(s.owner, "web_resync", target), "NOT_FOUND");
    assert.equal(await s.e.fail(s.owner, "web_select", { ...target, include: [], exclude: [] }), "NOT_FOUND");
    assert.equal(await s.e.fail(s.owner, "web_resync_confirm", { ...target, apply: true }), "NOT_FOUND");
    assert.equal(await s.e.fail(s.owner, "web_discover", { ...target, ...options() }), "NOT_FOUND");
  }
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [999_999], exclude: [] }), "NOT_FOUND");
  assert.equal(await s.e.fail(s.owner, "web_resync_confirm", { agentId: s.agentId, sourceId: id, apply: true }), "CONFLICT");
  const m = await s.e.user("둘째 관리자", { role: "admin" });
  assert.equal((await s.e.run(m, "web_pages", { agentId: s.agentId, sourceId: id, tab: "ok" })).tabs.ok, 2);
  await s.e.run(m, "web_resync", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.equal(await s.e.fail(await s.e.member(), "web_pages", { agentId: s.agentId, sourceId: id, tab: "ok" }), "PERMISSION_DENIED");
});

// ── Cloudflare의 오류 ───────────────────────────
test("Cloudflare의 속도 제한과 장애는 기다렸다가 다시 보낸다(Retry-After를 지킨다)", async () => {
  const s = await setup();
  putSite(s.svc, []);
  s.svc.submitErrors.push([429, 30], [429], [503], [500]);
  const before = s.e.ctx.state.clock;
  const id = await discover(s);
  assert.equal(s.svc.sent.length, 5);
  assert.ok(s.e.ctx.state.clock - before >= 30_000, "Retry-After를 지킨다");
  assert.equal((await sourceOf(s.e, id)).status, "review");
});

test("결과를 적고 진행 위치를 저장하지 못한 채 끊겨도 같은 쪽이 두 줄이 되지 않는다", async () => {
  const s = await setup();
  putSite(s.svc, ["a", "b"]);
  const r = await s.e.run(s.owner, "web_discover", { agentId: s.agentId, ...options() });
  await loseCursorAfterRecords(s, r.sourceId);
  assert.deepEqual((await view(s, r.sourceId)).tabs, { ok: 3, failed: 0, excluded: 0 });
  assert.equal((await rowsOf(s, r.sourceId)).length, 3);
});

test(`Cloudflare에 계속 닿지 못하면(${MAX_JOB_FAILURES}번) 자료를 실패로 표시하고 다시 시도를 준다`, async () => {
  const s = await setup();
  putSite(s.svc);
  s.svc.down = true;
  const id = await discover(s);
  const src = await sourceOf(s.e, id);
  assert.deepEqual([src.status, src.error, s.svc.calls, (await rowsOf(s, id)).length], ["failed", "web_unavailable", MAX_JOB_FAILURES, 0]);
  assert.match((await view(s, id)).progress.errorText, /지금은 읽지 못합니다/);
  s.svc.down = false;
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.equal((await sourceOf(s.e, id)).status, "review");
});

test("인증 실패는 수집을 바로 멈춘다. 로그와 응답에 토큰이 없다", async () => {
  const s = await setup();
  putSite(s.svc);
  const logs: string[] = [], real = { warn: console.warn, error: console.error, log: console.log };
  console.warn = console.error = console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    s.svc.unauthorized = true;
    const id = await discover(s);
    assert.deepEqual([(await sourceOf(s.e, id)).error, s.svc.calls], ["web_unauthorized", 1]);
    assert.ok(!logs.join("\n").includes(CF_TOKEN) && !logs.join("\n").includes("secret.example") && !logs.join("\n").includes("도움말의"));
    assert.ok(!JSON.stringify([await view(s, id), await jobsFor(s, id)]).includes(CF_TOKEN));
  } finally { Object.assign(console, real); }
});

test(`사이트 작업이 실패로 끝나면 새 작업으로 다시 읽고(${WEB_PAGE_ATTEMPTS}번까지), 그래도 안 되면 수집이 실패한다. 결과가 지워졌으면 새로 읽는다`, async () => {
  const s = await setup();
  putSite(s.svc);
  s.svc.site.set(ROOT, { ...s.svc.site.get(ROOT)!, job: "failed" });
  const id = await discover(s);
  assert.deepEqual([s.svc.urls().length, (await sourceOf(s.e, id)).error, await totalChunks(s.e)], [WEB_PAGE_ATTEMPTS, "web_unavailable", 0]);

  const t = await setup();
  putSite(t.svc);
  t.svc.recordsError = 404;
  const tid = await discover(t);
  assert.deepEqual([t.svc.urls().length, (await sourceOf(t.e, tid)).status, (await view(t, tid)).tabs.ok], [2, "review", 4]);
});

test(`브라우저로 다시 읽는 한 쪽 작업이 실패하면 ${WEB_PAGE_ATTEMPTS}번까지 다시 읽고, 그 쪽만 "지금은 읽지 못함"이 된다`, async () => {
  const s = await setup();
  putSite(s.svc, ["js", "a"]);
  s.svc.site.set(U("js"), { html: htmlPage("껍데기", "불러오는 중"), always: { job: "failed" } });
  const id = await discover(s);
  assert.equal(s.svc.sent.filter((x) => x.url === U("js") && x.render).length, WEB_PAGE_ATTEMPTS);
  const v = await view(s, id, "failed");
  assert.deepEqual(v.items.map((x: any) => [x.url, x.fetchState, x.selectable]), [[U("js"), "unavailable", false]]);
  assert.match(v.items[0].stateText, /지금은 읽지 못합니다/);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await view(s, id)).tabs.ok], ["review", 2]);
});

test("작업이 사라지거나 실패로 끝나면 안전망이 수집을 다시 넣거나 실패로 닫는다. 지운 자료의 작업은 아무것도 쓰지 않는다", async () => {
  const s = await setup();
  putSite(s.svc, ["a"]);
  const id = await indexed(s);
  const before = await snapshot(s, id);
  await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId: id });
  await s.e.ctx.system.delete(core.ingestJobs).where(eq(core.ingestJobs.sourceId, id));
  s.e.ctx.queue.length = 0;
  assert.equal((await sweepIngestJobs(s.e.ctx.anon) as any).webQueued, 0, "방금 만든 것은 건드리지 않는다");
  s.e.ctx.state.clock += LEASE_MS + 1_000;
  assert.equal((await sweepIngestJobs(s.e.ctx.anon) as any).webQueued, 1);
  await s.e.ctx.system.update(core.ingestJobs).set({ state: "failed", finishedAt: new Date(s.e.ctx.now() + 1_000) }).where(eq(core.ingestJobs.sourceId, id));
  s.e.ctx.state.clock += LEASE_MS + 2_000;
  assert.equal((await sweepIngestJobs(s.e.ctx.anon) as any).webClosed, 1);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await sourceOf(s.e, id)).error, await snapshot(s, id)], ["failed", "web_job_failed", before]);
  s.e.ctx.queue.length = 0;
  await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId: id });
  await runJobTick(s.e.ctx.anon, {}, { maxBatches: 2 });
  await s.e.run(s.owner, "source_delete", { agentId: s.agentId, sourceIds: [id] });
  await work(s.e);
  assert.equal(await totalChunks(s.e), 0);
});

// ── 다시 읽기 ───────────────────
test("다시 읽기: 바뀐 쪽만 다시 임베딩하고, 새 쪽은 색인하고, 사람이 뺀 쪽은 그대로 둔다. 사이트 작업 하나로 읽는다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, page("시작", "시작", [U("a"), U("b"), U("hub")]));
  s.svc.site.set(U("a"), page("a"));
  s.svc.site.set(U("b"), page("b"));
  s.svc.site.set(U("hub"), page("hub", "길목", [U("leaf")]));
  s.svc.site.set(U("leaf"), page("leaf"));
  const id = await discover(s);
  const hub = (await rowOf(s, id, U("hub"))).id;
  await select(s, id, [], [hub]);
  s.svc.sent = []; s.ai.reset();
  s.svc.site.set(U("b"), page("b", "b의 고친 글"));
  s.svc.site.set(ROOT, page("시작", "시작", [U("a"), U("b"), U("hub"), U("new")]));
  s.svc.site.set(U("new"), page("new", "새 쪽"));
  await resync(s, id);
  assert.equal(s.ai.embedCalls.length, 3, "바뀐 b, 새 쪽, 링크가 늘어 글이 바뀐 시작 쪽만");
  assert.deepEqual(s.ai.embedCalls.flat().map((t) => (/b의 고친/.test(t) ? "b" : /새 쪽/.test(t) ? "new" : /시작/.test(t) ? "start" : t)).sort(), ["b", "new", "start"]);
  assert.deepEqual(s.svc.sent.map((x) => [x.url, x.limit]), [[ROOT, WEB_MAX_PAGES]]);
  assert.deepEqual([await answersWith(s, "b의 고친"), await answersWith(s, "b쪽의"), await answersWith(s, "새 쪽"), await answersWith(s, "leaf쪽"), await answersWith(s, "길목")], [true, false, true, true, false]);
  assert.deepEqual([(await rowOf(s, id, U("hub"))).fetchState, (await rowOf(s, id, U("hub"))).content, (await sourceOf(s.e, id)).status, (await view(s, id)).confirm], ["excluded", null, "ready", null]);
});

test("글이 같으면 다시 임베딩하지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), before = await snapshot(s, id);
  await resync(s, id);
  assert.deepEqual([s.ai.embedCalls.length, await snapshot(s, id), (await sourceOf(s.e, id)).status], [0, before, "ready"]);
});

test("다시 읽는 동안에는 옛 조각이 답하고, 수집이 끝나기 전에는 아무것도 바뀌지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), before = await snapshot(s, id);
  s.svc.site.set(U("a"), page("a", "a의 새 글"));
  s.svc.runningPolls = 2; // Cloudflare가 읽는 동안
  let checked = 0;
  await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId: id });
  for (let i = 0; i < 6; i++) {
    s.e.ctx.state.clock += 2_000;
    await runJobTick(s.e.ctx.anon, {}, { maxBatches: 1 });
    const [job] = (await jobsFor(s, id)).filter((j: any) => j.kind === "web_resync" && j.state !== "done");
    if (!job) break;
    assert.deepEqual(await snapshot(s, id), before);
    const row = (await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0];
    assert.deepEqual([row.status === "queued" || row.status === "processing", row.usingOldContent], [true, true]);
    checked++;
  }
  assert.ok(checked > 2);
  await work(s.e);
  assert.equal(await answersWith(s, "a의 새 글"), true);
});

/** 색인한 자료를 만든 뒤 사이트를 바꾸고 다시 읽는다. 쓰던 쪽의 모습이 그대로인지 본다 */
async function untouched(change: (svc: FakeCrawl) => void, names = ["a", "b", "c"]) {
  const s = await setup();
  putSite(s.svc, names);
  const id = await indexed(s), before = await snapshot(s, id), chunks = await searchable(s.e, s.agentId);
  change(s.svc);
  await resync(s, id);
  const check = async () => { assert.deepEqual(await snapshot(s, id), before); assert.deepEqual(await searchable(s.e, s.agentId), chunks); };
  await check();
  return { s, id, check };
}

test("crawler-interface 4.3: 첫 `not_found` — 덮어쓰지도 지우지도 않는다. 서로 다른 관측에서 두 번 이어질 때만 지운다", async () => {
  const { s, id, check } = await untouched((svc) => svc.site.set(U("a"), { fail: "not_found" }));
  assert.equal((await view(s, id)).confirm.lost, 1);
  await confirm(s, id, true);
  await check();
  assert.match((await view(s, id)).items.find((x: any) => x.url === U("a")).stateText, /전에 읽은 내용.*없는 쪽/);
  await resync(s, id); // 둘째 관측
  assert.deepEqual([(await view(s, id)).confirm, await answersWith(s, "a쪽"), (await rowsOf(s, id)).length], [{ lost: 1, message: "1쪽이 실패하거나 사라졌습니다. 적용할까요?" }, true, 4]);
  await confirm(s, id, true);
  assert.deepEqual([await answersWith(s, "a쪽"), (await rowsOf(s, id)).length, await answersWith(s, "b쪽")], [false, 3, true]);
});

test("crawler-interface 4.3: 같은 관측을 두 번 받으면 한 번이다 — 진행 위치를 잃어 같은 결과를 다시 적어도 지우지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s);
  s.svc.site.set(U("a"), { fail: "not_found" });
  await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId: id });
  await loseCursorAfterRecords(s, id);
  assert.equal((await view(s, id)).confirm.lost, 1);
  await confirm(s, id, true);
  assert.deepEqual([((await rowOf(s, id, U("a"))).fetchMeta as any).notFound.count, await answersWith(s, "a쪽"), (await rowsOf(s, id)).length], [1, true, 4]);
});

test("crawler-interface 4.3: 사이에 다른 관측이 끼면 `not_found`는 이어지지 않는다 — 지우지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s);
  for (const spec of [{ fail: "not_found" }, page("a"), { fail: "not_found" }, { fail: "http_error" }, { fail: "not_found" }]) {
    s.svc.site.set(U("a"), spec as PageSpec);
    await resync(s, id);
    if ((await view(s, id)).confirm) await confirm(s, id, true);
  }
  assert.deepEqual([await answersWith(s, "a쪽"), (await rowsOf(s, id)).length], [true, 4]);
});

for (const reason of ["robots", "busy", "forbidden", "login", "http_error", "unreachable", "timeout", "too_large", "not_html", "render_failed", "redirect_other_site"]) {
  test(`crawler-interface 4.3: \`${reason}\` — 덮어쓰지 않고 지우지 않는다. 까닭을 적는다`, async () => {
    const { s, id, check } = await untouched((svc) => svc.site.set(U("a"), { fail: reason }), ["a"]);
    for (let i = 0; i < 2; i++) { // 두 번 이어져도 지우지 않는다
      assert.equal((await view(s, id)).confirm.lost, 1);
      await confirm(s, id, true);
      await check();
      await resync(s, id);
    }
    await confirm(s, id, false);
    await check();
    const item = (await view(s, id)).items.find((x: any) => x.url === U("a"));
    assert.deepEqual([item.fetchState, item.selected], ["ok", true]);
    assert.match(item.stateText, /전에 읽은 내용/);
  });
}

const notCounted: [string, PageSpec][] = [
  ["모르는 까닭", { fail: "quantum_flux" }],
  ["본문이 없는 완료", { raw: record(U("a"), { html: null }) }],
  ["모르는 쪽 상태", { raw: { url: U("a"), status: "teleported" } }],
  ["모양이 틀린 결과", { raw: "<html>not a record</html>" }],
];
for (const [name, spec] of notCounted) {
  test(`crawler-interface 4.3: ${name} — 덮어쓰지도 지우지도 않고 쪽의 실패로 세지 않으며, 그 수집은 "목록에 없음"으로도 지우지 않는다`, async () => {
    const s = await setup();
    putSite(s.svc);
    const id = await indexed(s), before = await snapshot(s, id);
    s.svc.site.set(ROOT, page("도움말", "도움말", [U("a"), U("b")])); // c가 목록에서 빠졌다
    s.svc.site.set(U("a"), spec);
    await resync(s, id); await resync(s, id);
    const after = await snapshot(s, id);
    assert.deepEqual(after.filter((d) => d.url !== ROOT), before.filter((d) => d.url !== ROOT));
    assert.deepEqual([(await view(s, id)).confirm, await answersWith(s, "a쪽"), await answersWith(s, "c쪽"), ((await rowOf(s, id, U("a"))).fetchMeta as any).notFound ?? null], [null, true, true, null]);
  });
}

test("crawler-interface 4.3: Cloudflare가 알지만 읽지 않은 쪽(`skipped`, `queued`)은 덮어쓰지도 지우지도 않는다", async () => {
  for (const status of ["skipped", "queued", "cancelled"]) {
    const { s, id } = await untouched((svc) => svc.site.set(U("a"), { raw: { url: U("a"), status } }));
    assert.deepEqual([(await view(s, id)).confirm, await answersWith(s, "a쪽"), (await rowsOf(s, id)).length], [null, true, 4], status);
  }
});

test("crawler-interface 4.3: 다시 읽는 중에 Cloudflare가 멈추면 수집이 실패하고 아무것도 덮어쓰거나 지우지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), before = await snapshot(s, id);
  s.svc.site.set(ROOT, page("도움말", "바뀐 시작", [U("a")]));
  s.svc.onStart = () => { s.svc.down = true; }; // 작업을 받은 뒤 멈춘다
  await resync(s, id);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await sourceOf(s.e, id)).error, await snapshot(s, id)], ["failed", "web_unavailable", before]);
  const row = (await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0];
  assert.deepEqual([row.usingOldContent, await answersWith(s, "c쪽")], [true, true]);
});

for (const [name, spec] of [["`not_found`", { fail: "not_found" }], ["`robots`", { fail: "robots" }], ["모르는 까닭", { fail: "new_reason" }], ["작업 실패", { job: "failed" }]] as [string, PageSpec][]) {
  test(`crawler-interface 4.3: 시작 주소를 읽지 못하면(${name}) 수집이 실패하고 아무것도 덮어쓰거나 지우지 않는다`, async () => {
    const { s, id, check } = await untouched((svc) => { svc.site.clear(); svc.site.set(ROOT, spec); });
    for (let i = 0; i < 2; i++) await resync(s, id); // 두 번 넘게 이어져도
    await check();
    const src = await sourceOf(s.e, id);
    assert.deepEqual([src.status, src.error?.startsWith("web_"), (await view(s, id)).confirm], ["failed", true, null]);
    assert.deepEqual([...new Set(s.svc.urls())], [ROOT], "시작 주소의 작업만 건다");
    if (spec.fail === "not_found") assert.equal(((await rowOf(s, id, ROOT)).fetchMeta as any).notFound.count, 3, "횟수는 센다");
  });
}

test("crawler-interface 4.3: 글이 크게 줄면(200으로 오는 확인·로그인 화면) 확인 전에는 덮어쓰지 않는다. 버리면 그대로, 적용하면 바뀐다", async () => {
  const s = await setup();
  putSite(s.svc);
  s.svc.site.set(U("a"), { html: htmlPage("a 안내", longText("a쪽", 60)) });
  const id = await indexed(s), before = await snapshot(s, id);
  s.svc.site.set(U("a"), { html: htmlPage("확인", longText("로그인해 주세요", 14)) });
  await resync(s, id);
  const v = await view(s, id);
  assert.deepEqual([v.confirm?.lost, await snapshot(s, id), v.progress.discovering, await answersWith(s, "a쪽의 60번째")], [1, before, false, true]);
  assert.equal((await s.e.run(s.owner, "source_list", { agentId: s.agentId })).items[0].detail.needsConfirm, true);
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [], exclude: [] }), "SOURCE_BUSY");
  await confirm(s, id, false);
  assert.deepEqual([(await view(s, id)).confirm, await snapshot(s, id), (await sourceOf(s.e, id)).status], [null, before, "ready"]);
  await resync(s, id);
  await confirm(s, id, true);
  assert.deepEqual([await answersWith(s, "로그인해 주세요"), await answersWith(s, "a쪽의"), (await sourceOf(s.e, id)).status], [true, false, "ready"]);
});

test("crawler-interface 4.3: 쓰던 쪽이 읽을 글 없음이 되면 덮어쓰지 않는다", async () => {
  const { s, id, check } = await untouched((svc) => svc.site.set(U("a"), { html: htmlPage("빈 화면", "잠시만") }));
  await confirm(s, id, true);
  await check();
});

test("읽지 못한 길목 아래의 쪽은 Cloudflare가 닿지 못해도 지우지 않는다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, page("시작", "시작", [U("hub")]));
  s.svc.site.set(U("hub"), page("hub", "길목", [U("leaf")]));
  s.svc.site.set(U("leaf"), page("leaf"));
  const id = await indexed(s);
  s.svc.site.set(U("hub"), { fail: "unreachable" });
  await resync(s, id);
  assert.ok(!s.svc.readUrls().includes(U("leaf")), "Cloudflare는 leaf에 닿지 못했다");
  assert.equal((await view(s, id)).confirm.lost, 1, "줄어든 것은 길목 하나다");
  await confirm(s, id, true);
  assert.deepEqual([await answersWith(s, "leaf쪽"), (await rowsOf(s, id)).length], [true, 3]);
});

test("목록에 없는 쪽은 수집이 온전히 끝났을 때만, 확인을 받아 지운다. 사람이 뺀 쪽은 지우지 않고 다시 나타나도 색인하지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), c = (await rowOf(s, id, U("c"))).id;
  await select(s, id, [], [c]);
  s.svc.site.set(ROOT, page("도움말", "도움말", [U("a")]));
  await resync(s, id);
  assert.deepEqual([(await view(s, id)).confirm.lost, (await rowsOf(s, id)).length, await answersWith(s, "b쪽")], [1, 4, true]);
  await confirm(s, id, true);
  assert.deepEqual([(await rowsOf(s, id)).length, await answersWith(s, "b쪽"), (await rowOf(s, id, U("c"))).fetchState], [3, false, "excluded"]);
  putSite(s.svc);
  await resync(s, id);
  assert.deepEqual([await answersWith(s, "b쪽"), await answersWith(s, "c쪽"), (await rowOf(s, id, U("c"))).fetchState], [true, false, "excluded"]);
});

test("S24: Cloudflare 장애, 모르는 까닭, 본문 없는 결과, 모양이 틀린 결과가 섞인 다시 읽기는 아무것도 지우거나 덮어쓰지 않고 옛 내용으로 답한다", async () => {
  const { s, id, check } = await untouched((svc) => {
    svc.site.set(U("a"), { raw: record(U("a"), { html: null }) });
    svc.site.set(U("b"), { fail: "mystery" });
    svc.site.set(U("c"), { raw: { url: U("c"), status: "errored", outcome: "brand_new_outcome" } });
    svc.site.set(U("d"), { raw: "<html>not json shape</html>" });
    svc.submitErrors.push([503]);
  }, ["a", "b", "c", "d"]);
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await view(s, id)).confirm], ["ready", null], "수집은 끝까지 돌았다");
  await check();
  s.svc.down = true;
  await resync(s, id);
  await check();
  assert.equal((await sourceOf(s.e, id)).error, "web_unavailable");
});

test("넘겨 보낸 쪽: 방문자 출처 링크는 결과의 최종 주소다. 같은 곳으로 넘어가는 쪽은 한 줄이고 다시 읽어도 늘지 않는다", async () => {
  for (const order of [[U("old"), U("moved")], [U("moved"), U("old")]]) {
    const s = await setup();
    s.svc.site.set(ROOT, page("시작", "시작", order));
    s.svc.site.set(U("old"), page("옮긴", "옮긴 쪽", [], { finalUrl: U("moved") }));
    s.svc.site.set(U("moved"), page("옮긴", "옮긴 쪽"));
    const id = await indexed(s);
    const urls = async () => (await rowsOf(s, id)).map((d) => d.url).sort();
    assert.deepEqual(await urls(), [ROOT, U("moved")].sort(), order.join());
    for (let i = 0; i < 2; i++) await resync(s, id);
    assert.deepEqual([await urls(), (await view(s, id)).confirm, await answersWith(s, "옮긴 쪽")], [[ROOT, U("moved")].sort(), null, true], order.join());
    const [hit] = (await s.e.ctx.system.execute(sql`select d.url from chunks c join documents d on d.id = c.document_id where c.text like '%옮긴 쪽%'`) as any).rows;
    assert.equal(hit.url, U("moved"));
    // 옛 주소의 링크가 사라지고 새 주소만 남아도 그 글을 지우지 않는다
    s.svc.site.set(ROOT, page("시작", "시작", [U("moved")]));
    await resync(s, id);
    assert.deepEqual([(await view(s, id)).confirm, await urls()], [null, [ROOT, U("moved")].sort()], order.join());
  }
});

test("시작 주소를 넘겨 보낸 최종 주소로 고쳐 다시 발견해도 글이 남는다", async () => {
  for (const mode of ["page", "crawl"]) {
    const s = await setup();
    s.svc.site.set(ROOT, page("옛 시작", "시작", [], { finalUrl: U("home") }));
    s.svc.site.set(U("home"), page("새 시작", "시작"));
    const id = await indexed(s, { mode });
    await s.e.run(s.owner, "web_discover", { agentId: s.agentId, sourceId: id, ...options({ mode, url: U("home") }) });
    await work(s.e);
    if ((await view(s, id)).confirm) await confirm(s, id, true);
    await select(s, id);
    assert.deepEqual([(await rowsOf(s, id)).map((d) => d.url), (await sourceOf(s.e, id)).status, await answersWith(s, "시작의 1번째")], [[U("home")], "ready", true], mode);
  }
});

test("실패한 다시 발견을 다시 시도하면 같은 종류로 돌아 review가 된다", async () => {
  const s = await setup();
  putSite(s.svc, ["a"]);
  const id = await indexed(s);
  s.svc.down = true;
  await s.e.run(s.owner, "web_discover", { agentId: s.agentId, sourceId: id, ...options({ exclude: ["*/none"] }) });
  await work(s.e);
  s.svc.down = false;
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.equal((await sourceOf(s.e, id)).status, "review");
});

test("한글 경로는 주소 검색으로 찾는다", async () => {
  const s = await setup();
  const url = new URL(`${ROOT}/배송`).href;
  s.svc.site.set(ROOT, page("시작", "시작", [`${ROOT}/배송`]));
  s.svc.site.set(url, page("x", "내용"));
  const id = await discover(s, { include: ["/help/배송"] });
  assert.deepEqual((await view(s, id, "ok", { q: "배송" })).items.map((x: any) => x.url), [url]);
});

test("규칙으로 뺀 쪽으로 넘겨 보내는 쪽은 그 글을 저장하지 않는다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, page("시작", "시작", [U("event/1"), U("a")]));
  s.svc.site.set(U("event/1"), page("event", "행사"));
  s.svc.site.set(U("a"), page("a", "넘긴 행사", [], { finalUrl: U("event/1") }));
  const id = await discover(s, { exclude: ["*/event/*"] });
  assert.ok((await rowsOf(s, id)).every((d) => !/넘긴 행사|행사의/.test(d.content ?? "")));
  assert.equal((await view(s, id, "excluded")).items.length, 1);
});

// ── 옵션을 고쳐 다시 발견, 한도 ───────────────────────
test("옵션을 고쳐 다시 발견하면 review가 되고 옛 내용이 답한다. 앞의 선택은 같은 주소에 이어지고, 새 규칙에 걸린 쪽은 빠진다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), b = (await rowOf(s, id, U("b"))).id;
  await select(s, id, [], [b]);
  s.svc.site.set(U("a"), page("a", "a의 새 글"));
  await s.e.run(s.owner, "web_discover", { agentId: s.agentId, sourceId: id, ...options({ exclude: ["*/c"] }) });
  await work(s.e);
  assert.equal((await sourceOf(s.e, id)).status, "review");
  assert.deepEqual([await answersWith(s, "a의 새 글"), await answersWith(s, "a쪽"), await answersWith(s, "c쪽")], [false, true, false]);
  const ok = await view(s, id), ex = await view(s, id, "excluded");
  assert.deepEqual(ok.items.map((x: any) => [x.url, x.selected]), [[ROOT, true], [U("a"), true]]);
  assert.deepEqual(ex.items.map((x: any) => [x.url, x.selectable]), [[U("b"), true], [U("c"), false]]);
  assert.deepEqual(ex.config.exclude, ["*/c"]);
  await select(s, id);
  assert.deepEqual([await answersWith(s, "a의 새 글"), await answersWith(s, "a쪽의"), (await sourceOf(s.e, id)).status], [true, false, "ready"]);
  await s.e.run(s.owner, "web_discover", { agentId: s.agentId, sourceId: id, ...options({ mode: "page" }) });
  await work(s.e);
  assert.deepEqual((await rowsOf(s, id)).map((d) => d.url), [ROOT]);
});

test("질의 문자열을 따로 보던 것을 끄면 합쳐진 쪽이 한 줄이 된다", async () => {
  const s = await setup();
  s.svc.site.set(ROOT, page("시작", "시작", [U("list?p=1"), U("list?p=2")]));
  s.svc.site.set(U("list?p=1"), page("1", "첫 목록")); s.svc.site.set(U("list?p=2"), page("2", "둘째 목록"));
  const id = await indexed(s, { includeQuery: true });
  await s.e.run(s.owner, "web_discover", { agentId: s.agentId, sourceId: id, ...options() });
  await work(s.e);
  assert.equal((await view(s, id)).confirm.lost, 1);
  await confirm(s, id, true);
  assert.deepEqual((await rowsOf(s, id)).map((d) => d.url).sort(), [ROOT, U("list?p=1")].sort());
  assert.deepEqual([await answersWith(s, "첫 목록"), await answersWith(s, "둘째 목록")], [true, false]);
});

test("쪽 상한에 닿은 다시 읽기는 목록에 없는 쪽을 지우지 않는다(crawler-interface 4.3)", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s), before = (await rowsOf(s, id)).length;
  const many = Array.from({ length: WEB_MAX_PAGES + 5 }, (_x, i) => `n${i}`);
  for (const n of many) s.svc.site.set(U(n), page(n));
  s.svc.site.set(ROOT, page("도움말", "도움말", many.map(U)));
  await resync(s, id);
  assert.deepEqual([(await view(s, id)).progress.capped, (await view(s, id)).confirm, await answersWith(s, "a쪽"), await answersWith(s, "c쪽")], [true, null, true, true]);
  assert.ok((await rowsOf(s, id)).length >= before + WEB_MAX_PAGES - 1);
});

test("전부 실패하면 확인을 받는다", async () => {
  const { s, id, check } = await untouched((svc) => { for (const n of ["a", "b", "c"]) svc.site.set(U(n), { fail: "forbidden" }); });
  assert.equal((await view(s, id)).confirm.lost, 3);
  await check();
});

test("자료 수와 글자 수 한도가 웹 자료에도 걸린다", async () => {
  const s = await setup();
  putSite(s.svc, ["a", "b"]);
  const id = await discover(s);
  const filler = (await s.e.ctx.system.insert(core.sources).values({ agentId: s.agentId, type: "text", title: "큰 글", status: "ready" }).returning())[0];
  const [big] = await s.e.ctx.system.insert(core.documents).values({ agentId: s.agentId, sourceId: filler.id, title: "큰", status: "ready", charCount: MAX_AGENT_CHARS - 400 }).returning();
  assert.equal(await s.e.fail(s.owner, "web_select", { agentId: s.agentId, sourceId: id, include: [], exclude: [] }), "QUOTA_EXCEEDED");
  assert.deepEqual([(await sourceOf(s.e, id)).status, (await rowsOf(s, id)).filter((d) => d.content).length], ["review", 3], "아무것도 바뀌지 않는다");
  await s.e.ctx.system.update(core.documents).set({ charCount: 0 }).where(eq(core.documents.id, big.id));
  await select(s, id);
  // 다시 읽기에서 새 쪽이 넘치면 색인이 그 쪽을 실패로 닫는다
  const used = (await sourceOf(s.e, id)).charCount;
  await s.e.ctx.system.update(core.documents).set({ charCount: MAX_AGENT_CHARS - used - 10 }).where(eq(core.documents.id, big.id));
  putSite(s.svc, ["a", "b", "new"]);
  s.svc.site.set(ROOT, page("도움말", "도움말", [U("a"), U("b"), U("new")]));
  await resync(s, id);
  const added = await rowOf(s, id, U("new"));
  assert.deepEqual([added.status, added.errorCode, (await sourceOf(s.e, id)).status, await answersWith(s, "new쪽")], ["failed", "quota", "partial", false]);
  assert.match((await view(s, id)).items.find((x: any) => x.url === U("new")).stateText, /색인하지 못했습니다.*한도/);
  await s.e.ctx.system.update(core.documents).set({ charCount: 0 }).where(eq(core.documents.id, big.id));
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.deepEqual([(await sourceOf(s.e, id)).status, await answersWith(s, "new쪽")], ["ready", true]);
  for (let i = 0; i < MAX_AGENT_SOURCES - 2; i++) await s.e.ctx.system.insert(core.sources).values({ agentId: s.agentId, type: "text", title: `t${i}`, status: "ready" });
  assert.equal(await s.e.fail(s.owner, "web_discover", { agentId: s.agentId, ...options() }), "QUOTA_EXCEEDED");
});

test("색인이 실패한 웹 자료의 다시 시도는 고른 쪽만 색인하고 Cloudflare를 부르지 않는다. 고르기 전의 쪽은 색인하지 않는다", async () => {
  const s = await setup();
  putSite(s.svc, ["a", "b"]);
  const id = await discover(s);
  assert.equal(await s.e.fail(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }), "VALIDATION_FAILED");
  const b = (await rowOf(s, id, U("b"))).id;
  s.ai.embedError = Object.assign(new Error("x"), { status: 500 });
  await select(s, id, [], [b]);
  assert.equal((await sourceOf(s.e, id)).status, "failed");
  s.ai.embedError = null; s.svc.sent = [];
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id }); await work(s.e);
  assert.deepEqual([(await sourceOf(s.e, id)).status, s.svc.sent.length, await answersWith(s, "a쪽"), await answersWith(s, "b쪽")], ["ready", 0, true, false]);
});

test("한글 경로 주소로 만든 웹 자료의 기본 이름은 풀어서 쓴다", async () => {
  const s = await setup();
  const url = `${ROOT}/${encodeURIComponent("산업안전보건법")}`;
  s.svc.site.set(url, { html: htmlPage("산업안전보건법", longText("산업안전보건법")) });
  const id = await discover(s, { mode: "page", url });
  assert.equal((await sourceOf(s.e, id)).title, "site.example.com/help/산업안전보건법");
});

test("링크 따라갈 깊이를 정하면 작업에 깊이를 보내고 사이트맵은 보지 않는다", async () => {
  const s = await setup();
  putSite(s.svc);
  s.svc.sent = [];
  await discover(s, { depth: 1 });
  assert.deepEqual([s.svc.sent[0].body.depth, s.svc.sent[0].body.source], [1, "links"]);
  s.svc.sent = [];
  await discover(s);
  assert.deepEqual([s.svc.sent[0].body.depth, s.svc.sent[0].body.source], [undefined, "all"], "깊이를 정하지 않으면 보내지 않는다");
  assert.equal(await s.e.fail(s.owner, "web_discover", { agentId: s.agentId, ...options({ depth: 6 }) }), "VALIDATION_FAILED", "상한을 넘는 깊이는 받지 않는다");
});

test("읽는 중인 수집을 취소하면 담은 것을 버리고 앞선 내용은 그대로 둔다. 다시 시도하면 읽는다", async () => {
  const s = await setup();
  putSite(s.svc);
  const id = await indexed(s);
  const before = await snapshot(s, id), chunks = await totalChunks(s.e);
  s.svc.runningPolls = 3;
  await s.e.run(s.owner, "web_resync", { agentId: s.agentId, sourceId: id });
  assert.equal((await view(s, id)).progress.discovering, true, "읽는 중");
  await s.e.run(s.owner, "web_cancel", { agentId: s.agentId, sourceId: id });
  await work(s.e);
  const v = await view(s, id);
  assert.deepEqual([v.progress.discovering, v.progress.status, v.progress.error], [false, "failed", "web_canceled"]);
  assert.match(v.progress.errorText, /취소/);
  assert.deepEqual(await snapshot(s, id), before, "앞선 글은 그대로");
  assert.equal(await totalChunks(s.e), chunks);
  assert.equal(await s.e.fail(s.owner, "web_cancel", { agentId: s.agentId, sourceId: id }), "CONFLICT", "읽고 있지 않으면 취소할 것이 없다");
  s.svc.runningPolls = 0;
  await s.e.run(s.owner, "source_retry", { agentId: s.agentId, sourceId: id });
  await work(s.e);
  assert.equal((await view(s, id)).progress.discovering, false);
  assert.notEqual((await sourceOf(s.e, id)).error, "web_canceled", "다시 시도하면 새로 읽는다");
});
