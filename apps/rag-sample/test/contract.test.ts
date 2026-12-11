/** 계약: SSE 사건 모양(모르는 사건·필드는 무시), 대화 화면의 동작, 순수 함수, 관리 화면의 경로 표 */
import test from "node:test";
import assert from "node:assert/strict";
import { TransportError, readAnswerStream } from "../src/shared/sse.ts";
import { createChatStore, type ChatTransport } from "../src/shared/chat-controller.ts";
import { csvCell, qaKey, bigramQueryTerms, dayIn, dayStartUtc } from "../gencow/lib/pure.ts";
import { parseRoute } from "../src/admin/routes.ts";

const stream = (...parts: string[]) => new ReadableStream<Uint8Array>({ start(c) { const enc = new TextEncoder(); for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } });
const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const message = { seq: 2, role: "assistant", content: "답", state: "answered", at: new Date().toISOString() };

test("모르는 사건과 필드, 더 큰 v, 쪼개진 조각을 견디고 done까지 간다", async () => {
  const text = ev("meta", { v: 2, conversationId: 7, turnKey: "k", visitorSeq: 1, extra: 1 }) + ev("card", { v: 2 }) + ev("status", { v: 1, state: "calling_tool" }) + ev("delta", { v: 1, text: "안녕" }) + "event: weird\ndata: not-json\n\n" + ev("done", { v: 2, result: { mode: "ai", conversationId: 7, message } });
  const parts = text.match(/[\s\S]{1,7}/g)!;
  const got: string[] = [];
  const r = await readAnswerStream(stream(...parts), { delta: (t) => got.push(t), status: (s) => got.push(s) });
  assert.deepEqual(got, ["calling_tool", "안녕"]);
  assert.equal(r?.conversationId, 7);
});
test("모르는 result.mode와 message 없는 done은 결과 없음(history로 맞춘다). done 없이 끝나면 끊김", async () => {
  assert.equal(await readAnswerStream(stream(ev("done", { v: 1, result: { mode: "human", conversationId: 1 } })), {}), null);
  assert.equal(await readAnswerStream(stream(ev("done", { v: 1, result: { mode: "ai", conversationId: 1 } })), {}), null);
  await assert.rejects(readAnswerStream(stream(ev("delta", { v: 1, text: "x" })), {}), (e: any) => e.code === "DISCONNECTED");
  await assert.rejects(readAnswerStream(stream(ev("error", { v: 1, error: { code: "BUSY", message: "m" } })), {}), (e: any) => e.code === "BUSY");
});

function fakeTransport(plan: ((input: any) => Promise<any>)[]) {
  const sent: any[] = [];
  const t: ChatTransport = {
    async send(input) { sent.push(input); return plan.shift()!(input); },
    async history() { return { conversationId: null, messages: [] }; },
    async end() {}, async feedback() {},
  };
  return { t, sent };
}
const answer = (id: number) => async () => ({ mode: "ai", conversationId: id, message });

test("끝난 대화에 보내면 새 대화로 같은 글을 다시 보내고 알린다", async () => {
  const { t, sent } = fakeTransport([async () => { throw new TransportError("CONVERSATION_ENDED", "끝"); }, answer(9)]);
  const store = createChatStore(() => t);
  store.setState({ conversationId: 3 });
  await store.getState().send("질문");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].conversationId, null);
  assert.notEqual(sent[0].turnKey, sent[1].turnKey);
  assert.equal(store.getState().conversationId, 9);
  assert.match(store.getState().info!, /새 대화/);
});
test("연결이 끊기면 글을 남기고 같은 turnKey로 다시 보낸다", async () => {
  const { t, sent } = fakeTransport([async () => { throw new TransportError("DISCONNECTED", "끊김"); }, answer(1)]);
  const store = createChatStore(() => t);
  await store.getState().send("질문");
  const retry = store.getState().error!.retry!;
  assert.equal(store.getState().messages[0].failed, true);
  await store.getState().send(retry.text, retry.turnKey);
  assert.equal(sent[1].turnKey, sent[0].turnKey);
  assert.deepEqual(store.getState().messages.map((m) => [m.role, !!m.failed]), [["visitor", false], ["assistant", false]]);
});
test("한도와 속도 제한은 입력을 돌려주고, 멈추기는 받던 글을 멈춘 답으로 남긴다", async () => {
  const { t } = fakeTransport([async () => { throw new TransportError("LIMIT_REACHED", "한도"); }]);
  const store = createChatStore(() => t);
  await store.getState().send("긴 질문");
  assert.equal(store.getState().draft, "긴 질문");
  const slow: ChatTransport = { ...t, send: (_i, on, signal) => new Promise((_r, reject) => { on.delta?.("받던 글"); signal.addEventListener("abort", () => reject(new Error("abort"))); }) };
  const s2 = createChatStore(() => slow);
  const p = s2.getState().send("질문");
  await new Promise((r) => setTimeout(r, 1));
  s2.getState().stop();
  await p;
  assert.deepEqual(s2.getState().messages.at(-1)?.state, "stopped");
  assert.equal(s2.getState().messages.at(-1)?.content, "받던 글");
});
test("모르는 결과 모양이면 history로 맞춘다", async () => {
  let loaded = 0;
  const t: ChatTransport = { async send(_i, on) { on.meta?.({ conversationId: 4, turnKey: "k", visitorSeq: 1 }); return null; }, async history() { loaded++; return { conversationId: 4, messages: [] }; }, async end() {} };
  const store = createChatStore(() => t);
  await store.getState().send("질문");
  assert.equal(loaded, 1);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().error, null);
});

test("새 대화: 화면은 바로 비고, 서버의 대화가 끝난 뒤에 다음 질문을 보낸다", async () => {
  const order: string[] = [];
  let finish = () => {};
  const t: ChatTransport = {
    async send(input) { order.push(`send:${input.conversationId}`); return { conversationId: 2, message } as any; },
    async history() { return { conversationId: null, messages: [] }; },
    end: (id) => new Promise((r) => { finish = () => { order.push(`end:${id}`); r(); }; }),
  };
  const store = createChatStore(() => t);
  store.setState({ conversationId: 1 });
  store.getState().restart();
  assert.deepEqual([store.getState().conversationId, store.getState().messages.length], [null, 0]);
  const sending = store.getState().send("다음 질문");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(order, []);
  finish();
  await sending;
  assert.deepEqual(order, ["end:1", "send:null"]);
});

test("CSV 수식 방지, Q&A 키, 두 글자 토큰, 날짜 경계", () => {
  for (const v of ["=1+1", "+1", "-1", "@a", "\tx", "\nx"]) assert.match(csvCell(v), /^"?'/, JSON.stringify(v));
  assert.equal(csvCell("보통 글"), "보통 글");
  assert.equal(qaKey("환불은  어떻게 해요?"), qaKey("환불은 어떻게해요"));
  assert.ok(bigramQueryTerms("환불은 어떻게 하나요").includes("환불"));
  assert.equal(dayIn("Asia/Seoul", Date.parse("2026-11-27T14:59:00Z")), "2026-11-27");
  assert.equal(dayIn("Asia/Seoul", Date.parse("2026-11-27T15:00:00Z")), "2026-11-28");
  assert.equal(dayStartUtc("Asia/Seoul", "2026-11-28").toISOString(), "2026-11-27T15:00:00.000Z");
});
test("관리 화면의 경로 표", () => {
  assert.deepEqual(parseRoute("/admin"), { page: "agents" });
  assert.deepEqual(parseRoute("/login"), { page: "login" });
  assert.deepEqual(parseRoute("/admin/agents/3/sources"), { page: "agent", agentId: 3, tab: "sources" });
  assert.deepEqual(parseRoute("/admin/agents/3"), { page: "agent", agentId: 3, tab: "playground" });
  assert.deepEqual(parseRoute("/admin/team?tab=settings"), { page: "team" });
  for (const p of ["/admin/agents/x", "/admin/agents/3/nope", "/admin/agents/3/sources/1", "/admin/zzz", "/agents/3"]) assert.equal(parseRoute(p).page, "not-found", p);
});
