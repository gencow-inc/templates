/** 대화 기록, 답 고치기, 삭제, 분석, 사용량, 정리 */
import test from "node:test";
import assert from "node:assert/strict";
import { runMaintenance } from "../gencow/lib/data/system.ts";
import { today } from "../gencow/lib/quota.ts";
import { core, eq, makeEnv, seedDoc, type Env } from "./harness.ts";

async function setup() {
  const e = await makeEnv();
  const owner = await e.admin();
  await e.run(owner, "settings_update", { dailyAnswerLimit: 1000 });
  const agentId = (await e.run(owner, "agent_create", { name: "안내", template: "homepage" })).agentId as number;
  await seedDoc(e, agentId, { title: "이용 안내", chunks: ["영업 시간은 평일 9시부터 6시까지입니다."] });
  return { e, owner, agentId };
}
let turn = 0;
const ask = (e: Env, owner: string, agentId: number, message: string) => e.run(owner, "preview_ask", { agentId, turnKey: `op${++turn}`, message });
/** 미리보기 대화를 랜딩의 대화로 바꾼다. 게스트를 새로 만들거나 준 사용자로 한다 */
const asLanding = async (e: Env, id: number, userId: string | null = null) => {
  const visitorId = userId ? null : (await e.ctx.system.insert(core.visitors).values({}).returning({ id: core.visitors.id }))[0].id;
  await e.ctx.system.update(core.conversations).set({ channel: "chat", userId, visitorId }).where(eq(core.conversations.id, id));
};

test("근거 없음 → 답 고치기 → 같은 질문에서 저장한 Q&A가 근거 1번(S15, 기준 6)", async () => {
  const { e, owner, agentId } = await setup();
  e.ai.script.reply = "[[NO_BASIS]]";
  const first = await ask(e, owner, agentId, "주차장은 어디에 있나요?");
  assert.equal(first.message.state, "no_basis");
  const detail = await e.run(owner, "conversation_get", { agentId, conversationId: first.conversationId });
  const answer = detail.messages.find((m: any) => m.role === "assistant");
  const saved = await e.run(owner, "message_revise", { agentId, messageId: answer.id, title: "주차장 위치", questions: ["주차장은 어디에 있나요?"], answer: "건물 뒤편 지하 1층에 주차장이 있습니다." });
  await e.drain();
  assert.equal((await e.run(owner, "source_get", { agentId, sourceId: saved.sourceId })).status, "ready");
  // 이미 고친 답이면 같은 자료를 고친다
  const again = await e.run(owner, "message_revise", { agentId, messageId: answer.id, title: "주차장 위치", questions: ["주차장은 어디에 있나요?", "주차 되나요"], answer: "지하 1층입니다." });
  assert.equal(again.sourceId, saved.sourceId);
  await e.drain();
  e.ai.script.reply = "지하 1층입니다 [1]";
  await e.run(owner, "preview_new", { agentId });
  const second = await ask(e, owner, agentId, "주차장은 어디에 있나요");
  const evidence = await e.run(owner, "preview_evidence", { agentId, messageId: (await e.run(owner, "preview_history", { agentId })).messages.at(-1).messageId });
  assert.equal(evidence.items[0].no, 1);
  assert.equal(evidence.items[0].title, "주차장 위치");
  assert.equal(second.message.state, "answered");
});

test("대화 목록: 물은 사람으로 거르기, 내용 검색의 %는 글자, 다른 에이전트의 번호는 NOT_FOUND", async () => {
  const { e, owner, agentId } = await setup();
  const mem = await e.user("김사용", { email: "kim@example.test" });
  const a = await ask(e, owner, agentId, "영업 시간이 100% 맞나요");
  await asLanding(e, a.conversationId);
  await e.run(owner, "preview_new", { agentId });
  const b = await ask(e, owner, agentId, "영업 시간 알려 주세요");
  await asLanding(e, b.conversationId, mem);
  const all = await e.run(owner, "conversation_list", { agentId });
  assert.equal(all.total, 2);
  const pct = await e.run(owner, "conversation_list", { agentId, q: "0%" });
  assert.deepEqual(pct.items.map((x: any) => x.id), [a.conversationId]);
  assert.match(pct.items[0].match, /100%/);
  assert.equal((await e.run(owner, "conversation_list", { agentId, q: "_ 시" })).total, 0);
  assert.equal((await e.run(owner, "conversation_list", { agentId, filters: { who: "guest" } })).total, 1);
  const users = await e.run(owner, "conversation_list", { agentId, filters: { who: "user" } });
  assert.deepEqual(users.items.map((x: any) => [x.id, x.who]), [[b.conversationId, { kind: "user", id: mem, name: "김사용", email: "kim@example.test" }]]);
  assert.equal((await e.run(owner, "conversation_list", { agentId, filters: { user: "KIM@" } })).total, 1);
  assert.equal((await e.run(owner, "conversation_list", { agentId, filters: { user: "없는 사람" } })).total, 0);
  const detail = await e.run(owner, "conversation_get", { agentId, conversationId: b.conversationId });
  assert.deepEqual([detail.who.email, detail.messages.map((m: any) => m.role)], ["kim@example.test", ["visitor", "assistant"]]);
  assert.equal(await e.fail(mem, "conversation_get", { agentId, conversationId: b.conversationId }), "PERMISSION_DENIED");
  assert.equal((await e.run(owner, "conversation_list", { agentId, filters: { channel: "preview" } })).total, 0);
  assert.equal(await e.fail(owner, "conversation_list", { agentId, q: "가" }), "VALIDATION_FAILED");
  assert.equal(await e.fail(owner, "conversation_list", { agentId, filters: { from: "2020-01-01", to: "2026-01-01" } }), "VALIDATION_FAILED");
  const other = (await e.run(owner, "agent_create", { name: "다른", template: "blank" })).agentId;
  assert.equal(await e.fail(owner, "conversation_get", { agentId: other, conversationId: a.conversationId }), "NOT_FOUND");
});

test("삭제 뒤 글은 어디에도 없다. 모든 대화 삭제는 이름을 확인한다", async () => {
  const { e, owner, agentId } = await setup();
  const a = await ask(e, owner, agentId, "영업 시간");
  await asLanding(e, a.conversationId);
  assert.equal((await e.run(owner, "conversation_delete", { agentId, conversationIds: [a.conversationId, 999999] })).deleted, 1);
  assert.equal((await e.ctx.system.select().from(core.messages)).length, 0);
  const mem = await e.member();
  await ask(e, owner, agentId, "또 묻기 영업");
  assert.equal(await e.fail(mem, "conversation_delete_all", { agentId, confirmName: "안내" }), "PERMISSION_DENIED");
  assert.equal(await e.fail(owner, "conversation_delete_all", { agentId, confirmName: "x" }), "CONFIRM_MISMATCH");
  await e.run(owner, "conversation_delete_all", { agentId, confirmName: "안내" });
  await e.drain();
  assert.equal((await e.ctx.system.select().from(core.conversations)).length, 0);
});

test("분석에서 미리보기를 빼고, 사용량에는 지운 에이전트가 남는다", async () => {
  const { e, owner, agentId } = await setup();
  await ask(e, owner, agentId, "영업 시간");
  let a = await e.run(owner, "analytics_get", { agentId, range: 7 });
  assert.equal(a.current.conversations, 0);
  assert.equal(a.daily.length, 7);
  const [c] = await e.ctx.system.select().from(core.conversations);
  await asLanding(e, c.id);
  a = await e.run(owner, "analytics_get", { agentId, range: 7 });
  assert.deepEqual([a.current.conversations, a.current.visitorMessages, a.current.answers], [1, 1, 1]);
  assert.deepEqual(a.who, { guest: 1, user: 0 });
  assert.equal(a.daily.at(-1).answered + a.daily.at(-1).noBasis, 1);
  assert.equal((await e.run(owner, "analytics_get", { agentId: null, range: 30 })).current.conversations, 1);
  const usage = await e.run(owner, "usage_get", { from: today(), to: today() });
  assert.equal(usage.total.answers, 1);
  await e.run(owner, "agent_delete", { agentId, confirmName: "안내" });
  await e.drain();
  assert.equal((await e.ctx.system.select().from(core.chunks)).length, 0);
  assert.equal((await e.ctx.system.select().from(core.conversations)).length, 0);
  assert.equal((await e.run(owner, "usage_get", { from: today(), to: today() })).agents[0].name, "(삭제됨) 안내");
});

test("정리: 보관 기간이 지난 대화를 지우고 사용량은 남긴다. 하루 한 번. 무반응 대화는 끝낸다", async () => {
  const { e, owner, agentId } = await setup();
  await e.run(owner, "settings_update", { retentionDays: 30 });
  const old = await ask(e, owner, agentId, "영업 시간");
  await asLanding(e, old.conversationId);
  await e.ctx.system.update(core.conversations).set({ lastMessageAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(core.conversations.id, old.conversationId));
  await e.run(owner, "preview_new", { agentId });
  const stale = await ask(e, owner, agentId, "영업 시간 둘");
  await e.ctx.system.update(core.conversations).set({ lastMessageAt: new Date(Date.now() - 4 * 86_400_000), state: "ongoing", endedAt: null }).where(eq(core.conversations.id, stale.conversationId));
  // cron은 세션이 없는 평면에서 돈다
  const first: any = await runMaintenance(e.ctx.anon);
  assert.equal(first.daily.retention, 1);
  assert.equal(first.daily.idleEnded >= 1, true);
  assert.equal((await e.ctx.system.select().from(core.conversations)).length, 1);
  assert.equal((await e.ctx.system.select().from(core.usageDaily).where(eq(core.usageDaily.agentId, agentId)))[0].answers, 2);
  assert.equal((await runMaintenance(e.ctx.anon) as any).daily, "skipped");
});
