/** 미리보기 액션, 스트림 경로, 앱 설정 */
import test from "node:test";
import { MAX_AGENT_CHARS, MAX_OUTPUT_TOKENS, PREVIEW_ASK_MAX_OUTPUT_TOKENS, PREVIEW_ASK_TIMEOUT_MS } from "../gencow/constants.ts";
import assert from "node:assert/strict";
import { runAnswer } from "../gencow/lib/answer/pipeline.ts";
import { sseAnswer } from "../gencow/lib/answer/sse.ts";
import { NO_BASIS_MARK } from "../gencow/lib/answer/nobasis.ts";
import { NO_ANSWER_MESSAGE } from "../gencow/lib/config.ts";
import { AppError } from "../gencow/lib/errors.ts";
import { APP_ROW } from "../gencow/lib/quota.ts";
import { handlePreviewStream, previewStream } from "../gencow/stream.ts";
import { core, eq, httpError, makeEnv, seedDoc, type Env } from "./harness.ts";

async function setup(o: { limit?: number | null } = {}) {
  const e = await makeEnv();
  const owner = await e.admin(), mem = await e.user("둘째 관리자", { role: "admin" });
  const agentId: number = (await e.run(owner, "agent_create", { name: "안내", template: "blank" })).agentId;
  const doc = await seedDoc(e, agentId, { type: "web", title: "환불 안내", url: "https://example.com/refund", chunks: ["환불은 구매한 날부터 7일 안에 받습니다.", "환불 배송비는 고객이 냅니다."] });
  if (o.limit !== null) await e.run(owner, "settings_update", { dailyAnswerLimit: o.limit ?? 100 });
  let n = 0;
  const ask = (userId: string, over: Record<string, unknown> = {}) => e.run(userId, "preview_ask", { agentId, turnKey: `k${++n}`, message: "환불은 며칠 안에 받나요", ...over });
  const fail = (userId: string, over: Record<string, unknown> = {}) => e.fail(userId, "preview_ask", { agentId, turnKey: `f${++n}`, message: "환불은 며칠 안에 받나요", ...over });
  const patch = async (p: unknown) => { const g = await e.run(owner, "agent_get", { agentId }); await e.run(owner, "agent_update_draft", { agentId, baseRev: g.draftRev, patch: p }); };
  const used = async () => (await e.ctx.system.select().from(core.usageDaily).where(eq(core.usageDaily.agentId, APP_ROW)))[0]?.answers ?? 0;
  /** 스트림 경로를 세션 안에서 부른다. userId가 없으면 로그인하지 않은 요청 */
  const post = (userId: string | null, body: unknown) => {
    const request = new Request("https://app.example.test/api/preview/stream", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
    return userId === null ? handlePreviewStream({ context: e.ctx.anon && { ...e.ctx.session, auth: { requireAuth: () => { throw new Error("no session"); } } }, request }) : e.asUser(userId, (c) => handlePreviewStream({ context: c, request }));
  };
  return { e, owner, mem, agentId, doc, ask, fail, patch, used, post };
}
const parseSse = (text: string) => text.split("\n\n").filter(Boolean).map((block) => {
  const [first, second, ...rest] = block.split("\n");
  assert.ok(first.startsWith("event: ") && second.startsWith("data: ") && !rest.length, "event 한 줄, data 한 줄");
  return { event: first.slice(7), data: JSON.parse(second.slice(6)) };
});
const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 300; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error("기다린 조건이 오지 않았다"); };

test("preview_ask는 초안으로 답하고, 설정을 고치면 다음 질문부터 반영된다", async () => {
  const t = await setup();
  const first = await t.ask(t.owner);
  assert.deepEqual(Object.keys(first).sort(), ["conversationId", "message"]);
  assert.deepEqual([first.message.state, first.message.sources[0].url], ["answered", "https://example.com/refund"]);
  assert.doesNotMatch(t.e.ai.calls.at(-1)!.system, /새 지시문/);
  await t.patch({ instructions: { general: "새 지시문" }, model: "quality" });
  await t.ask(t.owner, { conversationId: first.conversationId });
  assert.match(t.e.ai.calls.at(-1)!.system, /새 지시문/);
  assert.equal(t.e.ai.calls.at(-1)!.tier, "quality");
  t.e.ai.script.reply = NO_BASIS_MARK;
  const no = await t.ask(t.owner, { conversationId: first.conversationId });
  assert.equal(no.message.content, NO_ANSWER_MESSAGE);
  const [c] = await t.e.ctx.system.select().from(core.conversations);
  assert.deepEqual([c.channel, c.userId, c.visitorId, c.lastSeq], ["preview", t.owner, null, 6]);
});

test("앱 한도가 비면 LIMIT_NOT_SET이고 AI 호출 0. 에이전트 한도는 값이 있을 때만 건다", async () => {
  const t = await setup({ limit: null });
  assert.equal(await t.fail(t.owner), "LIMIT_NOT_SET");
  assert.equal(t.e.ai.total, 0);
  await t.e.run(t.owner, "settings_update", { dailyAnswerLimit: 10 });
  await t.ask(t.owner);
  await t.e.ctx.system.update(core.agentGuardrails).set({ dailyAnswerLimit: 1 }).where(eq(core.agentGuardrails.agentId, t.agentId));
  const calls = t.e.ai.total;
  assert.equal(await t.fail(t.owner), "LIMIT_REACHED");
  assert.equal(t.e.ai.total, calls);
});

test("글자 수는 미리보기에도 걸린다(AI 호출 0)", async () => {
  const t = await setup();
  await t.e.ctx.system.update(core.agentGuardrails).set({ maxMessageChars: 5 }).where(eq(core.agentGuardrails.agentId, t.agentId));
  assert.equal(await t.fail(t.owner), "MESSAGE_TOO_LONG");
  assert.deepEqual([t.e.ai.total, await t.used()], [0, 0]);
  await t.ask(t.owner, { message: "환불" });
});

test("같은 turnKey 두 번은 한 번만 세고 답도 하나다", async () => {
  const t = await setup({ limit: 1 });
  const a = await t.ask(t.owner, { turnKey: "twice" });
  const b = await t.ask(t.owner, { turnKey: "twice" });
  assert.deepEqual(b, a);
  assert.equal(await t.used(), 1);
  assert.equal(t.e.ai.streamCalls + t.e.ai.completeCalls, 1);
});

test("한도 1에 동시 요청 20개: 생성은 정확히 한 번(한 사람, 여러 사람)", async () => {
  for (const people of [1, 20]) {
    const t = await setup({ limit: 1 });
    const users = [t.owner];
    for (let i = 1; i < people; i++) users.push(await t.e.user(`관리자 ${i}`, { role: "admin" }));
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_x, i) => t.ask(users[i % people])));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, `${people}명`);
    assert.ok(results.every((r) => r.status === "fulfilled" || ["BUSY", "LIMIT_REACHED"].includes((r.reason as AppError).code)));
    assert.equal(t.e.ai.streamCalls + t.e.ai.completeCalls, 1);
    assert.equal(await t.used(), 1);
  }
});

test("생성 실패는 AI_UNAVAILABLE, 크레딧 부족은 AI_CREDIT_EXHAUSTED이고 기록에 원인이 남는다", async () => {
  const t = await setup();
  t.e.ai.script.reply = httpError(500);
  assert.equal(await t.fail(t.owner), "AI_UNAVAILABLE");
  t.e.ai.script.reply = httpError(402);
  assert.equal(await t.fail(t.owner), "AI_CREDIT_EXHAUSTED");
  const h = await t.e.run(t.owner, "preview_history", { agentId: t.agentId });
  assert.deepEqual(h.messages.filter((m: any) => m.role === "assistant").map((m: any) => [m.state, m.errorCode]), [["error", "credit"]]);
});

test("preview_history는 내 대화만, preview_new 뒤에는 빈다. 끝난 대화에 보내면 CONVERSATION_ENDED, 남의 대화는 NOT_FOUND", async () => {
  const t = await setup();
  assert.deepEqual(await t.e.run(t.owner, "preview_history", { agentId: t.agentId }), { conversationId: null, messages: [] });
  const mine = await t.ask(t.owner, { turnKey: "h1" });
  const other = await t.ask(t.mem);
  assert.notEqual(other.conversationId, mine.conversationId);
  const h = await t.e.run(t.owner, "preview_history", { agentId: t.agentId });
  assert.equal(h.conversationId, mine.conversationId);
  assert.deepEqual(h.messages.map((m: any) => [m.role, m.seq, m.noCitation, m.retrieved, m.revisedSourceId, m.errorCode, typeof m.messageId]), [["visitor", 1, false, null, null, null, "number"], ["assistant", 2, false, 2, null, null, "number"]]);
  assert.deepEqual(h.messages[1].sources, [{ no: 1, title: "환불 안내", url: "https://example.com/refund" }]);
  assert.equal(await t.fail(t.owner, { conversationId: other.conversationId }), "NOT_FOUND");
  // 대화 번호 없이 만든 대화가 여러 개여도 새 대화 뒤에는 옛 것이 나오지 않는다
  await t.ask(t.owner);
  assert.deepEqual(await t.e.run(t.owner, "preview_new", { agentId: t.agentId }), { ok: true });
  assert.deepEqual(await t.e.run(t.owner, "preview_history", { agentId: t.agentId }), { conversationId: null, messages: [] });
  assert.equal(await t.fail(t.owner, { conversationId: mine.conversationId }), "CONVERSATION_ENDED");
  assert.equal((await t.e.run(t.mem, "preview_history", { agentId: t.agentId })).conversationId, other.conversationId);
});

test("preview_evidence는 모델에 준 조각 전부를 주고, 조각이 없어지면 본문은 null이다. 점수는 없고 남의 답은 NOT_FOUND", async () => {
  const t = await setup();
  await t.ask(t.owner);
  const h = await t.e.run(t.owner, "preview_history", { agentId: t.agentId });
  const messageId = h.messages[1].messageId;
  const ev = await t.e.run(t.owner, "preview_evidence", { agentId: t.agentId, messageId });
  assert.deepEqual([ev.state, ev.noCitation, ev.retrieved, ev.items.length], ["answered", false, 2, 2]);
  assert.deepEqual(ev.items.map((x: any) => [x.no, x.cited]), [[1, true], [2, false]]);
  assert.deepEqual(Object.keys(ev.items[0]).sort(), ["cited", "no", "section", "text", "title", "url"]);
  assert.match(ev.items[0].section, /^환불 안내 > 부분 \d$/);
  assert.match(ev.items[0].text, /환불/);
  assert.equal(await t.e.fail(t.mem, "preview_evidence", { agentId: t.agentId, messageId }), "NOT_FOUND");
  assert.equal(await t.e.fail(t.owner, "preview_evidence", { agentId: t.agentId, messageId: h.messages[0].messageId }), "NOT_FOUND");
  await t.e.ctx.system.delete(core.documents).where(eq(core.documents.id, t.doc.documentId));
  const gone = await t.e.run(t.owner, "preview_evidence", { agentId: t.agentId, messageId });
  assert.deepEqual(gone.items.map((x: any) => [x.title, x.text, x.section]), [["환불 안내", null, ""], ["환불 안내", null, ""]]);
});

test("일반 사용자는 미리보기와 설정을 쓸 수 없다", async () => {
  const t = await setup();
  const plain = await t.e.member();
  for (const name of ["preview_history", "preview_new"]) assert.equal(await t.e.fail(plain, name, { agentId: t.agentId }), "PERMISSION_DENIED");
  assert.equal(await t.fail(plain), "PERMISSION_DENIED");
  assert.equal(await t.e.fail(plain, "settings_get"), "PERMISSION_DENIED");
});

// ── 스트림 경로 ───────────────────────────────────
test("스트림: meta → status → delta → done, 모든 data에 v: 1, done의 글은 검증한 글이다", async () => {
  const t = await setup();
  assert.ok(previewStream);
  t.e.ai.script.reply = "환불은 7일 안입니다 [1] [8]";
  const res = await t.post(t.owner, { agentId: t.agentId, turnKey: "s1", message: "환불 기간" });
  assert.equal(res.status, 200);
  assert.deepEqual([res.headers.get("content-type"), res.headers.get("cache-control"), res.headers.get("x-accel-buffering")], ["text/event-stream; charset=utf-8", "no-cache, no-transform", "no"]);
  const events = parseSse(await res.text());
  assert.deepEqual(events.map((x) => x.event).filter((x, i, a) => x !== "delta" || a[i - 1] !== "delta"), ["meta", "status", "status", "delta", "done"]);
  assert.ok(events.every((x) => x.data.v === 1));
  assert.deepEqual(Object.keys(events[0].data).sort(), ["conversationId", "turnKey", "v", "visitorSeq"]);
  assert.deepEqual(events.filter((x) => x.event === "status").map((x) => x.data.state), ["searching", "writing"]);
  assert.equal(events.filter((x) => x.event === "delta").map((x) => x.data.text).join(""), "환불은 7일 안입니다 [1] [8]");
  assert.equal(events.at(-1)!.data.result.message.content, "환불은 7일 안입니다 [1]");
  // 같은 turnKey: 다시 세지 않고 meta + done. preview_ask로 불러도 같은 결과
  const calls = t.e.ai.total;
  const again = parseSse(await (await t.post(t.owner, { agentId: t.agentId, turnKey: "s1", message: "환불 기간" })).text());
  assert.deepEqual(again.map((x) => x.event), ["meta", "done"]);
  assert.deepEqual(await t.ask(t.owner, { turnKey: "s1", message: "환불 기간" }), again[1].data.result);
  assert.deepEqual([t.e.ai.total, await t.used()], [calls, 1]);
});

test("스트림: 근거 없음은 delta 없이 done이다", async () => {
  const t = await setup();
  t.e.ai.script.reply = NO_BASIS_MARK;
  t.e.ai.script.chunk = 1;
  const text = await (await t.post(t.owner, { agentId: t.agentId, turnKey: "n", message: "환불" })).text();
  const events = parseSse(text);
  assert.deepEqual(events.map((x) => x.event), ["meta", "status", "status", "done"]);
  assert.equal(events.at(-1)!.data.result.message.state, "no_basis");
  assert.ok(!text.includes("NO_BASIS") && !text.includes("[["));
});

test("스트림을 열기 전의 실패는 JSON 본문과 HTTP 상태다(AI 호출 0)", async () => {
  const t = await setup({ limit: null });
  const expect = async (res: Response, status: number, code: string) => {
    assert.equal(res.status, status, code);
    assert.match(res.headers.get("content-type")!, /^application\/json/);
    const body: any = await res.json();
    assert.deepEqual([body.ok, body.v, body.error.code, typeof body.error.message], [false, 1, code, "string"]);
    return body;
  };
  const body = { agentId: t.agentId, turnKey: "p", message: "환불" };
  await expect(await t.post(null, body), 401, "AUTH_REQUIRED");
  await expect(await t.post(await t.e.member(), body), 403, "PERMISSION_DENIED");
  await expect(await t.post(t.owner, "{깨진"), 400, "VALIDATION_FAILED");
  await expect(await t.post(t.owner, { agentId: "1", turnKey: "p", message: "환불" }), 400, "VALIDATION_FAILED");
  await expect(await t.post(t.owner, { ...body, agentId: 999 }), 404, "NOT_FOUND");
  await expect(await t.post(t.owner, body), 429, "LIMIT_NOT_SET");
  await t.e.run(t.owner, "settings_update", { dailyAnswerLimit: 0 });
  await expect(await t.post(t.owner, body), 429, "LIMIT_REACHED");
  await expect(await t.post(t.owner, { ...body, message: "가".repeat(4001) }), 400, "MESSAGE_TOO_LONG");
  await t.e.ctx.system.update(core.rateCounters).set({ count: 100_000 }).where(eq(core.rateCounters.key, `team:${t.owner}`));
  const limited = await expect(await t.post(t.owner, body), 429, "RATE_LIMITED");
  assert.equal(limited.error.retryAfterSec, 60);
  assert.equal(t.e.ai.total, 0);
});

test("스트림이 열린 뒤의 실패는 error 사건 하나로 끝난다", async () => {
  const t = await setup();
  t.e.ai.script.failAfter = 4;
  const events = parseSse(await (await t.post(t.owner, { agentId: t.agentId, turnKey: "e", message: "환불" })).text());
  assert.deepEqual([events[0].event, events.at(-1)!.event], ["meta", "error"]);
  assert.equal(events.filter((x) => x.event === "done" || x.event === "error").length, 1);
  assert.deepEqual([events.at(-1)!.data.v, events.at(-1)!.data.error.code], [1, "AI_UNAVAILABLE"]);
  assert.ok(!JSON.stringify(events).includes("sk-secret"));
});

test("읽는 쪽이 끊으면 모델 호출을 멈추고 stopped 행만 남긴다", async () => {
  const t = await setup();
  t.e.ai.script.reply = "긴 답 ".repeat(100) + "[1]";
  t.e.ai.script.delayMs = 5;
  const res = await t.post(t.owner, { agentId: t.agentId, turnKey: "c", message: "환불" });
  const reader = res.body!.getReader();
  let seen = "";
  while (!seen.includes("event: delta")) seen += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  const answer = async () => (await t.e.ctx.system.select().from(core.messages).where(eq(core.messages.role, "assistant")))[0];
  await until(async () => !!(await answer()));
  assert.deepEqual([(await answer()).state, (await answer()).content], ["stopped", ""]);
  assert.equal(t.e.ai.calls.at(-1)!.signal!.aborted, true);
});

test("sseAnswer: 아무것도 내보내기 전에 중단으로 끝나면 JSON, 연 뒤면 error. 요청의 중단 신호가 이어진다", async () => {
  const map = (e: unknown) => ({ status: 502, payload: { code: (e as AppError).code, message: "x" } });
  const early = await sseAnswer(null, async () => ({ kind: "stopped", conversationId: 1 }), map);
  assert.equal(early.status, 502);
  assert.equal((await early.json() as any).error.code, "GENERATION_FAILED");
  const late = await sseAnswer(null, async (h) => { h.status("searching"); h.meta({ conversationId: 1, turnKey: "a", visitorSeq: 1 }); return { kind: "stopped", conversationId: 1 }; }, map);
  assert.deepEqual(parseSse(await late.text()).map((x) => x.event), ["meta", "error"]);
  const stop = new AbortController();
  stop.abort();
  await sseAnswer({ signal: stop.signal }, async (_h, signal) => { assert.equal(signal.aborted, true); throw new AppError("BUSY"); }, map);
  assert.equal(typeof runAnswer, "function");
});

// ── 설정 ─────────────────────────────────────────
test("settings_get과 settings_update는 관리자만. 감사 기록에는 바뀐 칸 이름만 남는다", async () => {
  const t = await setup({ limit: null });
  const empty = await t.e.run(t.mem, "settings_get");
  assert.deepEqual(empty, { orgName: "", guestEnabled: true, dailyAnswerLimit: null, retentionDays: null, agentCharLimit: null, agentCharDefault: MAX_AGENT_CHARS, aiPausedReason: null, todayAnswers: 0 });
  assert.equal(await t.e.fail(await t.e.member(), "settings_update", { guestEnabled: false }), "PERMISSION_DENIED");
  const next = await t.e.run(t.owner, "settings_update", { orgName: "  우리   회사 ", guestEnabled: false, dailyAnswerLimit: 5, retentionDays: 30 });
  assert.deepEqual([next.orgName, next.guestEnabled, next.dailyAnswerLimit, next.retentionDays], ["우리 회사", false, 5, 30]);
  await t.e.run(t.owner, "settings_update", { dailyAnswerLimit: null, orgName: "우리 회사" });
  await t.e.run(t.owner, "settings_update", { dailyAnswerLimit: null });
  const logs = (await t.e.ctx.system.select().from(core.auditEvents).orderBy(core.auditEvents.id)).filter((x: any) => x.type === "settings.update");
  assert.deepEqual(logs.map((x: any) => [...x.detail.fields].sort()), [["dailyAnswerLimit", "guestEnabled", "orgName", "retentionDays"], ["dailyAnswerLimit"]]);
  assert.ok(!JSON.stringify(logs).includes("우리 회사"));
  for (const bad of [{ dailyAnswerLimit: -1 }, { dailyAnswerLimit: 1_000_001 }, { dailyAnswerLimit: 1.5 }, { retentionDays: 0 }, { retentionDays: 3651 }, { guestEnabled: "no" }, { orgName: null }, { orgName: "가".repeat(101) }])
    assert.equal(await t.e.fail(t.owner, "settings_update", bad), "VALIDATION_FAILED", JSON.stringify(bad).slice(0, 60));
  await t.e.run(t.owner, "settings_update", { dailyAnswerLimit: 5 });
  await t.ask(t.owner);
  assert.equal((await t.e.run(t.mem, "settings_get")).todayAnswers, 1);
});

test("미리보기의 예비 경로(preview_ask)만 출력 상한과 시간을 낮춘다. 스트림은 앱의 상한을 쓴다", async () => {
  const t = await setup();
  await t.ask(t.owner);
  const ask = t.e.ai.calls.at(-1)!;
  assert.deepEqual([ask.maxOutputTokens, ask.timeoutMs], [PREVIEW_ASK_MAX_OUTPUT_TOKENS, PREVIEW_ASK_TIMEOUT_MS]);
  const r = await t.post(t.owner, { agentId: t.agentId, turnKey: "cap-stream", message: "환불은 며칠 안에 받나요" });
  await r.text();
  const stream = t.e.ai.calls.at(-1)!;
  assert.notEqual(stream, ask);
  assert.deepEqual([stream.maxOutputTokens, stream.timeoutMs], [undefined, undefined], "스트림은 기본값(MAX_OUTPUT_TOKENS, STREAM_TIMEOUT_MS)");
  assert.ok(PREVIEW_ASK_TIMEOUT_MS < 30_000 && PREVIEW_ASK_MAX_OUTPUT_TOKENS < MAX_OUTPUT_TOKENS);
});

test("이어서 보기(미리보기): preview_ask와 스트림 모두 끊긴 답에 붙는다", async () => {
  const t = await setup();
  t.e.ai.script.reply = "앞 글 [1]";
  t.e.ai.script.truncated = true;
  const first = await t.ask(t.owner);
  t.e.ai.script.reply = " 뒤 글";
  const viaAsk = await t.ask(t.owner, { conversationId: first.conversationId, continueSeq: first.message.seq, message: "" });
  assert.equal(viaAsk.message.content, "앞 글 [1] 뒤 글");
  t.e.ai.script.truncated = false;
  t.e.ai.script.reply = " 끝";
  const r = await t.post(t.owner, { agentId: t.agentId, conversationId: first.conversationId, continueSeq: first.message.seq, turnKey: "pc-2", message: "" });
  assert.match(await r.text(), /앞 글 \[1\] 뒤 글 끝/);
});
