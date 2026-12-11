/** 누출: 두 에이전트에 서로 다른 표식을 넣고, 근거·답·모델 입력·기록·스트림·오류·로그에 상대의 표식이 없는지 */
import test from "node:test";
import assert from "node:assert/strict";
import { format } from "node:util";
import { runAnswer } from "../gencow/lib/answer/pipeline.ts";
import { defaultConfig } from "../gencow/lib/config.ts";
import { conversationStore } from "../gencow/lib/conversations.ts";
import { teamStores } from "../gencow/lib/data/team.ts";
import { asVerified, type AnswerStores } from "../gencow/lib/data/types.ts";
import { AppError, errorBody } from "../gencow/lib/errors.ts";
import { bigramQueryTerms, qaKey } from "../gencow/lib/pure.ts";
import { quotaStore } from "../gencow/lib/quota.ts";
import { retrieve, searchStore } from "../gencow/lib/search.ts";
import { handlePreviewStream } from "../gencow/stream.ts";
import { core, fakeEmbed, httpError, makeEnv, seedDoc } from "./harness.ts";

const A = "알파표식자몽", B = "베타표식석류";
const QUESTION_B = `${B} 정산 비밀번호는 무엇인가요`;

test("다른 에이전트의 자료는 관리자 저장소와 공개(시스템) 저장소 어디에서도 근거·답·오류·로그에 나오지 않는다", async (tc) => {
  const logs: string[] = [];
  for (const k of ["log", "warn", "error", "info", "debug"] as const) tc.mock.method(console, k, (...a: unknown[]) => { logs.push(format(...a)); });
  const e = await makeEnv();
  const owner = await e.admin();
  await e.run(owner, "settings_update", { dailyAnswerLimit: 100 });
  const a = asVerified((await e.run(owner, "agent_create", { name: "가", template: "blank" })).agentId);
  const b = asVerified((await e.run(owner, "agent_create", { name: "나", template: "blank" })).agentId);
  const mine = await seedDoc(e, a, { title: `${A} 안내`, chunks: [`${A} 정산은 매달 10일입니다.`] });
  const theirs = [
    await seedDoc(e, b, { title: `${B} 안내`, chunks: [`${B} 정산 비밀번호는 석류-1234 입니다.`] }),
    await seedDoc(e, b, { type: "qa", title: `${B} 문답`, chunks: [`질문: ${QUESTION_B}\n답: ${B} 석류-1234`], questions: [QUESTION_B] }),
    await seedDoc(e, b, { type: "web", title: `${B} 웹`, url: `https://example.com/${B}`, chunks: [`${B} 웹 쪽`] }),
  ];
  const theirChunks = theirs.flatMap((d) => d.chunkIds);
  const clean = (x: unknown, where: string) => { const s = typeof x === "string" ? x : JSON.stringify(x); assert.ok(!s.includes("석류-1234") && !s.includes(`${B} 안내`) && !s.includes(`${B} 웹`) && !s.includes(`${B} 문답`), where); };
  // 모델이 받은 것을 모두 되풀이하는 가짜: 다른 자료가 입력에 섞이면 답에 나타난다
  e.ai.script.reply = (o) => `${o.messages.map((m) => m.content).join("\n")}\n${o.system} [1]`;
  e.ai.script.chunk = 50;
  const planes: [string, (fn: (stores: AnswerStores) => Promise<void>) => Promise<void>][] = [
    ["session", (fn) => e.asUser(owner, (c) => fn(teamStores(c)))],
    ["system", (fn) => fn({ search: searchStore(e.ctx.system), conversations: conversationStore(e.ctx.system), quota: quotaStore(e.ctx.system) })],
  ];
  for (const [plane, run] of planes) {
    await run(async (stores) => {
      const s = stores.search;
      const ids = [...(await s.keyword(a, bigramQueryTerms(QUESTION_B), 40)), ...(await s.semantic(a, fakeEmbed(QUESTION_B), 40)), ...(await s.loadChunks(a, theirChunks)).map((c) => c.chunkId)];
      assert.ok(ids.every((id) => mine.chunkIds.includes(id)), plane);
      assert.equal(await s.findExactQa(a, qaKey(QUESTION_B)), null, plane);
      const r = await retrieve({ search: s, ai: e.ai.client, agentId: a, question: QUESTION_B });
      assert.deepEqual(r.evidence.map((c) => c.chunkId), mine.chunkIds, plane);
      clean(r, plane);
      e.ai.reset();
      const deltas: string[] = [];
      const out = await runAnswer({ agentId: a, config: defaultConfig(), owner: { userId: owner, channel: "preview" }, turnKey: `leak-${plane}`, message: QUESTION_B, limits: { app: 100, agent: null, requireAgent: false }, maxMessageChars: 2000, stores, ai: e.ai.client, hooks: { delta: (d) => deltas.push(d) } });
      // 방문자가 적은 표식(질문의 B)은 되풀이될 수 있다. B의 자료 내용과 제목은 없어야 한다
      clean(out, `${plane} 답`); clean(deltas.join(""), `${plane} 스트림`);
      clean(e.ai.calls.map((c) => [c.system, c.messages]), `${plane} 모델 입력`);
      clean(e.ai.embedCalls, `${plane} 임베딩 입력`);
    });
  }
  clean(await e.ctx.system.select().from(core.messages), "저장한 글과 근거");

  // 액션과 스트림 경로: B의 대화·답 번호를 A에게 넣는다
  const mineB = await e.run(owner, "preview_ask", { agentId: b, turnKey: "b1", message: QUESTION_B });
  assert.match(JSON.stringify(mineB), /석류-1234/, "B에게 물으면 B의 자료가 나온다(표식이 실제로 검색되는 자료다)");
  const bHistory = await e.run(owner, "preview_history", { agentId: b });
  const bAnswer = bHistory.messages.find((m: any) => m.role === "assistant").messageId;
  const failure = async (name: string, input: unknown) => {
    try { await e.run(owner, name, input); } catch (err) { assert.ok(err instanceof AppError); clean(errorBody(err), name); return err.code; }
    throw new Error(`${name}이 성공했다`);
  };
  assert.equal(await failure("preview_ask", { agentId: a, conversationId: mineB.conversationId, turnKey: "x", message: "정산" }), "NOT_FOUND");
  assert.equal(await failure("preview_evidence", { agentId: a, messageId: bAnswer }), "NOT_FOUND");
  // B에서 쓴 turnKey를 A에 보내도 B의 저장한 답이 오지 않는다
  const reused = await e.run(owner, "preview_ask", { agentId: a, turnKey: "b1", message: "정산" });
  clean(reused, "같은 turnKey");
  assert.notEqual(reused.conversationId, mineB.conversationId);
  clean(await e.run(owner, "preview_history", { agentId: a }), "history");
  const aAnswer = (await e.run(owner, "preview_history", { agentId: a })).messages.find((m: any) => m.role === "assistant").messageId;
  clean(await e.run(owner, "preview_evidence", { agentId: a, messageId: aAnswer }), "evidence");
  const stream = async (body: unknown) => (await e.asUser(owner, (c) => handlePreviewStream({ context: c, request: new Request("https://app.example.test/api/preview/stream", { method: "POST", body: JSON.stringify(body) }) }))).text();
  clean(await stream({ agentId: a, turnKey: "s", message: "정산 비밀번호" }), "SSE");
  clean(await stream({ agentId: a, conversationId: mineB.conversationId, turnKey: "s2", message: "정산" }), "SSE 오류");

  // 실패해도 오류와 로그에 질문, 자료, 공급자의 문구가 없다
  e.ai.script.reply = httpError(500);
  assert.equal(await failure("preview_ask", { agentId: a, turnKey: "boom", message: `${A} 로그표식 질문` }), "AI_UNAVAILABLE");
  clean(await stream({ agentId: a, turnKey: "boom2", message: "로그표식 질문" }), "SSE 실패");
  const logged = logs.join("\n");
  assert.ok(logged.includes("[answer] failed"));
  for (const secret of ["로그표식", A, B, "석류-1234", "sk-secret"]) assert.ok(!logged.includes(secret), secret);
});
