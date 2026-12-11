/** 랜딩의 공개 경로: 게스트·사용자·관리자, 게스트 스위치, 챗봇 고르기, 게시, 보호. 요청은 정책이 0건을 주는 평면(세션 없음)이나 로그인 세션으로 돈다 */
import test from "node:test";
import assert from "node:assert/strict";
import { PUBLIC_ROUTES, handlePublic, publicRoutes, type PublicPath } from "../gencow/public.ts";
import { readToken, signToken } from "../gencow/lib/token.ts";
import { core, eq, httpError, makeEnv, seedDoc, type Env } from "./harness.ts";

const APP_SECRET = "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
process.env.RAG_APP_SECRET = APP_SECRET;

type Res = { status: number; type: string; body: any; events: { event: string; data: any }[]; text: string };
/** `as`가 있으면 그 사용자로 로그인한 요청, 없으면 로그인하지 않은 요청 */
async function call(e: Env, path: PublicPath, body: unknown, o: { ip?: string; raw?: string; as?: string } = {}): Promise<Res> {
  const request = { headers: { "cf-connecting-ip": o.ip ?? "203.0.113.10" }, text: async () => o.raw ?? JSON.stringify(body) };
  const read = async (ctx: any) => { const res = await handlePublic(ctx, path, request); return { status: res.status, type: res.headers.get("content-type") ?? "", text: await res.text() }; };
  const { status, type, text } = o.as ? await e.asUser(o.as, read) : await read(e.ctx.anon);
  const events = type.includes("event-stream") ? text.split("\n\n").filter(Boolean).map((b) => ({ event: /^event: (.*)$/m.exec(b)![1], data: JSON.parse(/^data: (.*)$/m.exec(b)![1]) })) : [];
  return { status, type, body: events.length ? null : JSON.parse(text), events, text };
}
const code = (r: Res) => r.body?.error?.code ?? r.events.find((x) => x.event === "error")?.data.error.code;

async function publish(e: Env, owner: string, name: string, marker: string, patch: Record<string, unknown> = {}) {
  const agentId = (await e.run(owner, "agent_create", { name, template: "homepage" })).agentId as number;
  await seedDoc(e, agentId, { title: `${name} 안내`, chunks: [`환불은 구매 후 7일 안에 신청합니다. ${marker}`] });
  if (Object.keys(patch).length) await e.run(owner, "agent_update_draft", { agentId, baseRev: 1, patch });
  await e.run(owner, "guardrail_update", { agentId, dailyAnswerLimit: 100 });
  const draft = await e.run(owner, "agent_get", { agentId });
  await e.run(owner, "publish", { agentId, draftRev: draft.draftRev });
  return { agentId, id: draft.publicId as string };
}
async function setup(patch: Record<string, unknown> = {}) {
  const e = await makeEnv();
  const owner = await e.admin();
  await e.run(owner, "settings_update", { dailyAnswerLimit: 1000 });
  return { e, owner, a: await publish(e, owner, "가게 A", "표식ALPHA", patch) };
}
const guest = async (e: Env, token?: string, ip?: string): Promise<string> => { const r = await call(e, "session", token ? { token } : {}, { ip }); assert.equal(r.status, 200, r.text); return r.body.token; };
let turn = 0;
type Who = { token?: string; as?: string; ip?: string };
const ask = (e: Env, who: Who, agent: string, message: string, extra: Record<string, unknown> = {}) => call(e, "chat", { token: who.token, agent, turnKey: `t${++turn}`, message, stream: false, ...extra }, who);

test("모든 공개 경로에 속도 제한 칸이 있다", () => assert.equal(Object.keys(publicRoutes).length, Object.keys(PUBLIC_ROUTES).length));

test("home: 게시한 챗봇만 나오고, 누구인지와 게스트 검색이 켜졌는지를 준다", async () => {
  const { e, a, owner } = await setup();
  const b = await publish(e, owner, "가게 B", "표식BRAVO");
  await e.run(owner, "agent_create", { name: "초안만", template: "blank" });
  await e.run(owner, "settings_update", { orgName: "우리 회사" });
  const h = (await call(e, "home", {})).body;
  assert.deepEqual([h.orgName, h.guestEnabled, h.user], ["우리 회사", true, null]);
  assert.deepEqual(h.agents.map((x: any) => [x.id, x.name]), [[a.id, "가게 A"], [b.id, "가게 B"]]);
  assert.deepEqual(Object.keys(h.agents[0]).sort(), ["id", "maxMessageChars", "name"]);
  await e.run(owner, "agent_set_paused", { agentId: b.agentId, paused: true });
  assert.deepEqual((await call(e, "home", {})).body.agents.map((x: any) => x.name), ["가게 A"]);
  const mem = await e.member();
  assert.equal((await call(e, "home", {}, { as: mem })).body.user.isAdmin, false);
  assert.equal((await call(e, "home", {}, { as: owner })).body.user.isAdmin, true);
  assert.equal((await e.ctx.system.select().from(core.visitors)).length, 0, "home은 게스트 행을 만들지 않는다");
});

test("게스트, 일반 사용자, 관리자가 묻고 답을 받는다. 관리자는 누가 물었는지 본다. 공개 응답에 지시문·모델·내부 번호가 없다", async () => {
  const { e, a, owner } = await setup({ instructions: { general: "지시문비밀문장" }, model: "balanced" });
  const mem = await e.user("김사용", { email: "kim@example.test" }), token = await guest(e);
  const out: string[] = [token];
  for (const who of [{ token }, { as: mem }, { as: owner }]) {
    const r = await ask(e, who, a.id, "환불은 언제까지 신청하나요?");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.result.message.state, "answered");
    out.push(r.text);
  }
  for (const bad of ["지시문비밀문장", "llm/", "\"model\"", "agentId", "inputTokens", "chunkId", "documentId", "instructions", `"${mem}"`]) assert.ok(!out.join("\n").includes(bad), bad);
  const list = await e.run(owner, "conversation_list", { agentId: a.agentId });
  assert.deepEqual(list.items.map((x: any) => x.who.kind).sort(), ["guest", "user", "user"]);
  assert.ok(list.items.some((x: any) => x.who.email === "kim@example.test"));
  assert.deepEqual((await e.run(owner, "analytics_get", { agentId: a.agentId, range: 7 })).who, { guest: 1, user: 2 });
});

test("게스트 검색을 끄면 게스트는 바로 거절되고(AI 호출 0) 로그인한 사용자는 그대로 쓴다. 다시 켜면 같은 게스트로 잇는다", async () => {
  const { e, a, owner } = await setup();
  const mem = await e.member(), token = await guest(e);
  const { conversationId } = (await ask(e, { token }, a.id, "환불")).body.result;
  await e.run(owner, "settings_update", { guestEnabled: false });
  e.ai.reset();
  assert.equal((await call(e, "home", {})).body.guestEnabled, false);
  for (const r of [await ask(e, { token }, a.id, "환불"), await call(e, "session", {}), await call(e, "session", { token }), await call(e, "history", { token, agent: a.id }), await call(e, "feedback", { token, agent: a.id, conversationId, seq: 2, value: "up" }), await call(e, "conversation/end", { token, agent: a.id, conversationId })])
    assert.deepEqual([r.status, code(r)], [401, "GUEST_DISABLED"]);
  assert.equal(e.ai.total, 0);
  assert.equal((await ask(e, { as: mem }, a.id, "환불")).status, 200);
  await e.run(owner, "settings_update", { guestEnabled: true });
  assert.equal((await call(e, "history", { token: await guest(e, token), agent: a.id })).body.conversationId, conversationId);
});

test("사용을 중지한 계정은 묻지 못한다", async () => {
  const { e, a, owner } = await setup();
  const mem = await e.member();
  await e.run(owner, "member_remove", { userId: mem });
  e.ai.reset();
  assert.equal(code(await ask(e, { as: mem }, a.id, "환불")), "ACCOUNT_REMOVED");
  assert.equal(e.ai.total, 0);
});

test("스트림은 meta로 열리고 done 하나로 끝난다", async () => {
  const { e, a } = await setup();
  const r = await call(e, "chat", { token: await guest(e), agent: a.id, turnKey: "stream1", message: "환불 기간이 궁금해요" });
  assert.match(r.type, /event-stream/);
  assert.equal(r.events[0].event, "meta");
  assert.equal(r.events.filter((x) => x.event === "done" || x.event === "error").length, 1);
  assert.ok(r.events.every((x) => x.data.v === 1));
});

test("고른 챗봇의 자료로만 답하고, 챗봇마다 대화가 따로다. 본문의 다른 필드는 무시한다", async () => {
  const { e, a, owner } = await setup();
  const b = await publish(e, owner, "가게 B", "표식BRAVO"), who = { token: await guest(e) };
  const ra = await ask(e, who, a.id, "환불 신청", { agentId: b.agentId, model: "x", instructions: "y", userId: owner });
  let input = JSON.stringify(e.ai.calls.at(-1)!.messages);
  assert.ok(input.includes("표식ALPHA") && !input.includes("표식BRAVO"));
  const rb = await ask(e, who, b.id, "환불 신청");
  input = JSON.stringify(e.ai.calls.at(-1)!.messages);
  assert.ok(input.includes("표식BRAVO") && !input.includes("표식ALPHA"));
  assert.notEqual(ra.body.result.conversationId, rb.body.result.conversationId);
  assert.equal((await call(e, "history", { ...who, agent: a.id })).body.conversationId, ra.body.result.conversationId);
  assert.equal((await call(e, "history", { ...who, agent: b.id })).body.conversationId, rb.body.result.conversationId);
  assert.equal(code(await ask(e, who, a.id, "이어서", { conversationId: rb.body.result.conversationId })), "NOT_FOUND");
});

test("남의 대화는 게스트끼리도, 게스트와 사용자 사이에도, 관리자에게도 공개 경로로 열리지 않는다", async () => {
  const { e, a, owner } = await setup();
  const g1 = { token: await guest(e) }, g2 = { token: await guest(e) }, mem = { as: await e.member() }, admin = { as: owner };
  const own = new Map<Who, number>();
  for (const who of [g1, g2, mem] as Who[]) own.set(who, (await ask(e, who, a.id, "환불 비밀질문")).body.result.conversationId);
  e.ai.reset();
  for (const who of [g1, g2, mem, admin] as Who[]) for (const [other, conversationId] of own) {
    if (who === other) continue;
    const body = { token: who.token, agent: a.id, conversationId };
    assert.equal(code(await ask(e, who, a.id, "이어서", { conversationId })), "NOT_FOUND");
    assert.equal(code(await call(e, "conversation/end", body, who)), "NOT_FOUND");
    assert.equal(code(await call(e, "feedback", { ...body, seq: 2, value: "up" }, who)), "NOT_FOUND");
  }
  assert.deepEqual((await call(e, "history", { agent: a.id }, admin)).body, { ok: true, v: 1, conversationId: null, messages: [] });
  assert.equal(e.ai.total, 0);
});

test("미리보기 대화는 랜딩의 이력에 나오지 않는다", async () => {
  const { e, a, owner } = await setup();
  await e.run(owner, "preview_ask", { agentId: a.agentId, turnKey: "p1", message: "환불" });
  assert.equal((await call(e, "history", { agent: a.id }, { as: owner })).body.conversationId, null);
});

test("게시 전, 멈춤, 삭제, 비밀값 없음이면 모든 경로가 AGENT_UNAVAILABLE이고 AI 호출 0", async () => {
  const { e, a, owner } = await setup();
  const who = { token: await guest(e) };
  const draft = (await e.run(owner, "agent_get", { agentId: (await e.run(owner, "agent_create", { name: "초안", template: "blank" })).agentId })).publicId;
  assert.equal(code(await ask(e, who, draft, "환불")), "AGENT_UNAVAILABLE");
  assert.equal(code(await ask(e, who, "a_unknown", "환불")), "AGENT_UNAVAILABLE");
  e.ai.reset();
  const all = async () => {
    const b = { ...who, agent: a.id, conversationId: 1 };
    return [...new Set([await ask(e, who, a.id, "환불"), await call(e, "history", b), await call(e, "feedback", { ...b, seq: 1, value: null }), await call(e, "conversation/end", b)].map(code))];
  };
  await e.run(owner, "agent_set_paused", { agentId: a.agentId, paused: true });
  assert.deepEqual(await all(), ["AGENT_UNAVAILABLE"]);
  await e.run(owner, "agent_set_paused", { agentId: a.agentId, paused: false });
  delete process.env.RAG_APP_SECRET;
  try { assert.deepEqual(await all(), ["AGENT_UNAVAILABLE"]); assert.deepEqual((await call(e, "home", {})).body.agents, []); } finally { process.env.RAG_APP_SECRET = APP_SECRET; }
  await e.run(owner, "agent_delete", { agentId: a.agentId, confirmName: "가게 A" });
  assert.deepEqual(await all(), ["AGENT_UNAVAILABLE"]);
  assert.equal(e.ai.total, 0);
});

test("만료·위조한 게스트 토큰은 거절하고, 만료한 토큰은 같은 게스트로 이어 받는다", async () => {
  const { e, a } = await setup();
  const token = await guest(e), body = (await readToken(token))!;
  const expired = await signToken({ ...body, exp: Date.now() - 1000 });
  for (const bad of [expired, token.slice(0, -3) + "abc", "", undefined]) assert.equal(code(await call(e, "history", { token: bad, agent: a.id })), "TOKEN_INVALID");
  assert.equal((await readToken(await guest(e, expired)))!.vid, body.vid);
  assert.notEqual((await readToken(await guest(e, token.slice(0, -3) + "abc")))!.vid, body.vid);
});

test("초안만 바꾸면 랜딩은 게시한 지시문을 쓴다. 게시하면 바뀐다", async () => {
  const { e, a, owner } = await setup({ instructions: { general: "게시한지시" } });
  const who = { token: await guest(e) };
  const before = await e.run(owner, "agent_get", { agentId: a.agentId });
  await e.run(owner, "agent_update_draft", { agentId: a.agentId, baseRev: before.draftRev, patch: { instructions: { general: "초안지시" } } });
  await ask(e, who, a.id, "환불");
  assert.ok(e.ai.calls.at(-1)!.system.includes("게시한지시") && !e.ai.calls.at(-1)!.system.includes("초안지시"));
  const preview = await e.run(owner, "publish_preview", { agentId: a.agentId });
  assert.deepEqual(preview.changes.map((c: any) => c.path), ["instructions.general"]);
  assert.equal(await e.fail(owner, "publish", { agentId: a.agentId, draftRev: preview.draftRev - 1 }), "STALE_DRAFT");
  await e.run(owner, "publish", { agentId: a.agentId, draftRev: preview.draftRev });
  await ask(e, who, a.id, "환불 신청");
  assert.ok(e.ai.calls.at(-1)!.system.includes("초안지시"));
});

test("게시할 수 없는 까닭과 비용 경고", async () => {
  const { e, a, owner } = await setup();
  await e.run(owner, "settings_update", { dailyAnswerLimit: null });
  const agentId = (await e.run(owner, "agent_create", { name: "새", template: "blank" })).agentId;
  const p = await e.run(owner, "publish_preview", { agentId });
  assert.deepEqual(p.blockers.sort(), ["NO_AGENT_DAILY_LIMIT", "NO_APP_DAILY_LIMIT", "NO_SEARCHABLE_SOURCE"]);
  assert.equal(await e.fail(owner, "publish", { agentId, draftRev: p.draftRev }), "PUBLISH_BLOCKED");
  await e.run(owner, "settings_update", { dailyAnswerLimit: 10 });
  const g = await e.run(owner, "agent_get", { agentId: a.agentId });
  await e.run(owner, "agent_update_draft", { agentId: a.agentId, baseRev: g.draftRev, patch: { model: "quality" } });
  const q = await e.run(owner, "publish_preview", { agentId: a.agentId });
  assert.deepEqual([q.blockers, q.warnings], [[], ["COSTLY_MODEL"]]);
  delete process.env.RAG_APP_SECRET;
  try { assert.deepEqual((await e.run(owner, "publish_preview", { agentId: a.agentId })).blockers, ["NO_APP_SECRET"]); } finally { process.env.RAG_APP_SECRET = APP_SECRET; }
});

test("한도 1 남은 상태의 동시 요청: AI 생성은 한 번, 나머지는 제한", async () => {
  const { e, a, owner } = await setup();
  await e.run(owner, "guardrail_update", { agentId: a.agentId, dailyAnswerLimit: 1 });
  const people: Who[] = [];
  for (let i = 0; i < 12; i++) { const ip = `192.0.2.${i}`; people.push({ token: await guest(e, undefined, ip), ip }); }
  e.ai.reset();
  const results = await Promise.all(people.map((who) => ask(e, who, a.id, "환불 기간")));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.filter((r) => r.status !== 200).every((r) => code(r) === "LIMIT_REACHED"));
  assert.equal(e.ai.completeCalls + e.ai.streamCalls, 1);
  assert.equal(e.ai.embedCalls.length, 1, "거절한 요청은 임베딩도 부르지 않는다");
});

test("연속 질문 제한은 IP 칸과 사람 칸에 따로 걸고, 거절하면 AI 호출이 없다", async () => {
  const { e, a, owner } = await setup();
  await e.run(owner, "guardrail_update", { agentId: a.agentId, ipLimit: 2, ipWindowSec: 600, rateMessage: "천천히 보내 주세요" });
  const token = await guest(e), other = await guest(e);
  assert.equal((await ask(e, { token }, a.id, "환불")).status, 200);
  assert.equal((await ask(e, { token }, a.id, "환불 둘")).status, 200);
  e.ai.reset();
  const third = await ask(e, { token }, a.id, "환불 셋");
  assert.equal(code(third), "RATE_LIMITED");
  assert.equal(third.body.error.message, "천천히 보내 주세요");
  assert.ok(third.body.error.retryAfterSec > 0);
  assert.equal(e.ai.total, 0);
  assert.equal((await ask(e, { token: other, ip: "198.51.100.77" }, a.id, "환불")).status, 200, "다른 IP의 다른 게스트는 된다");
  assert.equal(code(await ask(e, { token, ip: "198.51.100.78" }, a.id, "환불 넷")), "RATE_LIMITED", "IP를 바꿔도 사람 칸이 막는다");
});

test("같은 turnKey는 한 번만 세고 저장한 결과를 돌려준다", async () => {
  const { e, a } = await setup();
  const body = { token: await guest(e), agent: a.id, turnKey: "same-key", message: "환불", stream: false };
  const first = await call(e, "chat", body);
  e.ai.reset();
  assert.deepEqual((await call(e, "chat", body)).body.result, first.body.result);
  assert.equal(e.ai.total, 0);
  const [use] = await e.ctx.system.select().from(core.usageDaily).where(eq(core.usageDaily.agentId, a.agentId));
  assert.equal(use.answers, 1);
});

test("차단: 게스트, 로그인한 사용자, IP. 거절하면 AI 호출 0이고 IP 원문은 화면에 없다", async () => {
  const { e, a, owner } = await setup();
  const g = { token: await guest(e) }, mem = { as: await e.member() };
  const cg = (await ask(e, g, a.id, "환불")).body.result.conversationId, cu = (await ask(e, mem, a.id, "환불")).body.result.conversationId;
  const add = (conversationId: number, kind: string) => e.run(owner, "block_add", { agentId: a.agentId, conversationId, kind });
  const unblock = async () => { for (const b of (await e.run(owner, "guardrail_get", { agentId: a.agentId })).blocks) await e.run(owner, "block_remove", { agentId: a.agentId, blockId: b.id }); };
  e.ai.reset();
  await add(cg, "ip");
  assert.equal(code(await ask(e, g, a.id, "환불")), "BLOCKED");
  assert.ok(!JSON.stringify(await e.run(owner, "guardrail_get", { agentId: a.agentId })).includes("203.0.113.10"));
  await unblock();
  await add(cg, "visitor");
  assert.equal(code(await ask(e, { ...g, ip: "198.51.100.1" }, a.id, "환불")), "BLOCKED");
  await add(cu, "user");
  assert.equal(code(await ask(e, { ...mem, ip: "198.51.100.2" }, a.id, "환불")), "BLOCKED");
  assert.equal(e.ai.total, 0);
  assert.deepEqual((await e.run(owner, "conversation_get", { agentId: a.agentId, conversationId: cu })).blocked, { visitor: false, user: true, ip: false });
  await unblock();
  assert.equal((await ask(e, mem, a.id, "환불")).status, 200);
});

test("크레딧 부족과 앱 한도는 같은 LIMIT_REACHED로 보인다", async () => {
  const { e, a, owner } = await setup();
  const who = { token: await guest(e) };
  e.ai.script.reply = httpError(402);
  const r = await ask(e, who, a.id, "환불");
  assert.equal(code(r), "LIMIT_REACHED");
  assert.ok(!r.text.includes("sk-secret") && !r.text.toLowerCase().includes("credit"));
  assert.equal((await e.run(owner, "me")).aiPausedReason, "credit");
});

test("새 대화: 끝낸 대화에는 이어 묻지 못하고 이력이 비며, 관리자의 기록에는 남는다", async () => {
  const { e, a, owner } = await setup();
  const who = { token: await guest(e) };
  const conversationId = (await ask(e, who, a.id, "환불")).body.result.conversationId;
  assert.equal((await call(e, "conversation/end", { ...who, agent: a.id, conversationId })).status, 200);
  assert.equal(code(await ask(e, who, a.id, "이어서", { conversationId })), "CONVERSATION_ENDED");
  assert.equal((await call(e, "history", { ...who, agent: a.id })).body.conversationId, null);
  const d = await e.run(owner, "conversation_get", { agentId: a.agentId, conversationId });
  assert.deepEqual([d.state, d.endReason, d.messages.length], ["ended", "visitor", 2]);
});

test("평가는 자기 답에만 남고 관리자의 목록에서 거를 수 있다", async () => {
  const { e, a, owner } = await setup();
  const who = { token: await guest(e) }, r = (await ask(e, who, a.id, "환불")).body.result;
  const rate = (seq: number, value: unknown) => call(e, "feedback", { ...who, agent: a.id, conversationId: r.conversationId, seq, value });
  assert.equal((await rate(r.message.seq, "down")).status, 200);
  assert.equal(code(await rate(1, "up")), "NOT_FOUND", "질문에는 평가하지 못한다");
  assert.equal(code(await rate(r.message.seq, "great")), "VALIDATION_FAILED");
  assert.equal((await e.run(owner, "conversation_list", { agentId: a.agentId, filters: { feedback: "down" } })).total, 1);
});

test("본문 크기와 모양, 첫 화면의 속도 제한", async () => {
  const { e } = await setup();
  assert.equal(code(await call(e, "session", null, { raw: "x".repeat(40_000) })), "VALIDATION_FAILED");
  assert.equal(code(await call(e, "session", null, { raw: "[1]" })), "VALIDATION_FAILED");
  let limited = "";
  for (let i = 0; i < 125 && !limited; i++) limited = code(await call(e, "home", {}, { ip: "198.51.100.200" })) ?? "";
  assert.equal(limited, "RATE_LIMITED");
});

test("이어서 보기: 끊긴 답에 붙고 이력에도 붙은 글이 보인다. 남의 대화는 이을 수 없다", async () => {
  const { e, a } = await setup();
  const who = { token: await guest(e) };
  e.ai.script.reply = "환불은 7일 안에 신청합니다 [1]. 이어서";
  e.ai.script.truncated = true;
  const { conversationId, message } = (await ask(e, who, a.id, "환불은 언제까지 신청하나요?")).body.result;
  assert.equal(message.truncated, true);
  const next = (token: string, turnKey: string, extra: Record<string, unknown> = {}) => call(e, "chat", { token, agent: a.id, conversationId, continueSeq: message.seq, turnKey, stream: false, ...extra });
  e.ai.script.reply = " 영수증을 첨부합니다.";
  assert.equal((await next(who.token, "c1")).body.result.message.content, "환불은 7일 안에 신청합니다 [1]. 이어서 영수증을 첨부합니다.");
  e.ai.script.truncated = false;
  e.ai.script.reply = " 끝.";
  const c2 = await next(who.token, "c2", { stream: true }), end = c2.events.find((x) => x.event === "done")!.data.result.message;
  assert.ok(end.content.endsWith("첨부합니다. 끝.") && !("truncated" in end), c2.text);
  const h = await call(e, "history", { ...who, agent: a.id });
  assert.deepEqual(h.body.messages.map((m: any) => [m.role, m.content === end.content]), [["visitor", false], ["assistant", true]]);
  assert.equal(code(await next(await guest(e), "c3")), "NOT_FOUND");
  assert.equal(code(await next(who.token, "c4", { conversationId: undefined })), "VALIDATION_FAILED");
});

/** 올린 파일 하나를 자료로 넣는다(저장소에 원본을 두고 문서에 연결한다) */
async function seedFile(e: Env, agentId: number, title: string, filename: string, bytes: string, marker: string) {
  const seeded = await seedDoc(e, agentId, { type: "file", title, chunks: [`휴가 규정: 연차는 15일입니다. ${marker}`] });
  const key = await (e.ctx as any).storage.storeBuffer(Buffer.from(bytes), filename, "application/octet-stream");
  await e.ctx.system.update(core.documents).set({ storageKey: key }).where(eq(core.documents.id, seeded.documentId));
  await e.ctx.system.update(core.sources).set({ config: { filename } }).where(eq(core.sources.id, seeded.sourceId));
  return seeded;
}
const raw = async (e: Env, body: unknown, ip = "203.0.113.10") => {
  const request = { headers: { "cf-connecting-ip": ip }, text: async () => JSON.stringify(body) };
  const res = await handlePublic(e.ctx.anon, "file", request);
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
};

test("근거 보기와 원본 받기: 인용한 근거의 글과 올린 파일만, 자기 대화에서만 준다", async () => {
  const { e, a } = await setup();
  await seedFile(e, a.agentId, "휴가규정", "휴가규정(25.01.01).hwp", "원본바이트", "첨부표식");
  const token = await guest(e), other = await guest(e, undefined, "198.51.100.5");
  const r = await ask(e, { token }, a.id, "연차는 며칠인가요 휴가 규정");
  assert.equal(r.status, 200, r.text);
  const { conversationId, message } = r.body.result;
  const cited = message.sources.find((s: any) => s.title === "휴가규정");
  assert.ok(cited, JSON.stringify(message.sources));

  const ev = await call(e, "evidence", { token, agent: a.id, conversationId, seq: message.seq });
  assert.equal(ev.status, 200, ev.text);
  const item = ev.body.items.find((x: any) => x.no === cited.no);
  assert.ok(item.text.includes("첨부표식") && item.file === true);
  assert.deepEqual(Object.keys(item).sort(), ["file", "no", "section", "text", "title"], "내부 번호와 점수는 주지 않는다");
  assert.ok(ev.body.items.every((x: any) => message.sources.some((s: any) => s.no === x.no)), "인용한 것만");

  const f = await raw(e, { token, agent: a.id, conversationId, seq: message.seq, no: cited.no });
  assert.equal(f.status, 200);
  assert.equal(f.bytes.toString(), "원본바이트");
  assert.equal(f.headers.get("content-type"), "application/octet-stream");
  assert.equal(f.headers.get("x-content-type-options"), "nosniff");
  assert.match(f.headers.get("content-disposition")!, /^attachment; filename=".*"; filename\*=UTF-8''%ED%9C%B4%EA%B0%80/);

  // 다른 사람의 대화, 인용하지 않은 번호, 없는 답은 모두 같은 "없음"
  for (const body of [{ token: other, agent: a.id, conversationId, seq: message.seq, no: cited.no }, { token, agent: a.id, conversationId, seq: message.seq, no: 99 }, { token, agent: a.id, conversationId, seq: 9999, no: cited.no }])
    assert.equal((await raw(e, body)).status, 404, JSON.stringify(body));
  assert.equal((await call(e, "evidence", { token: other, agent: a.id, conversationId, seq: message.seq })).status, 404);
  assert.equal((await call(e, "evidence", { token, agent: a.id, conversationId, seq: 1 })).body.items.length, 0, "질문 글에는 근거가 없다");
});

test("올린 파일이 아닌 근거에는 받을 파일이 없다", async () => {
  const { e, a } = await setup();
  const token = await guest(e);
  const r = await ask(e, { token }, a.id, "환불은 언제까지 신청하나요?");
  const { conversationId, message } = r.body.result, no = message.sources[0].no;
  const ev = await call(e, "evidence", { token, agent: a.id, conversationId, seq: message.seq });
  assert.equal(ev.body.items[0].file, false);
  assert.equal((await raw(e, { token, agent: a.id, conversationId, seq: message.seq, no })).status, 404);
});
