/** E: 검색. 세션 평면(팀 저장소)과 시스템 평면(공개 저장소의 자리) 둘 다에서 본다 */
import test from "node:test";
import assert from "node:assert/strict";
import { ANSWER_EVIDENCE, ANSWER_PER_DOC } from "../gencow/constants.ts";
import { asVerified, type SearchStore } from "../gencow/lib/data/types.ts";
import { bigramQueryTerms, qaKey } from "../gencow/lib/pure.ts";
import { fuse, retrieve, searchStore, tsQueryOf } from "../gencow/lib/search.ts";
import { core, eq, fakeEmbed, httpError, makeEnv, seedDoc, type Env } from "./harness.ts";

async function setup() {
  const e = await makeEnv();
  const owner = await e.admin();
  const a = asVerified((await e.run(owner, "agent_create", { name: "가", template: "blank" })).agentId);
  const b = asVerified((await e.run(owner, "agent_create", { name: "나", template: "blank" })).agentId);
  /** 두 평면에서 같은 검사를 한다 */
  const planes = async (fn: (store: SearchStore, plane: string) => Promise<void>) => {
    await e.asUser(owner, (c) => fn(searchStore(c.db), "session"));
    await fn(searchStore(e.ctx.system), "system");
  };
  return { e, owner, a, b, planes };
}
const found = async (s: SearchStore, agentId: any, q: string) => ({
  kw: await s.keyword(agentId, bigramQueryTerms(q), 40),
  sem: await s.semantic(agentId, fakeEmbed(q), 40),
});

test("두 글자 키워드는 조사와 어미가 달라도 맞고, 하나라도 맞으면 후보다. 꺼진 문서·자료와 다른 에이전트는 어느 질의에도 없다", async () => {
  const { e, a, b, planes } = await setup();
  const on = await seedDoc(e, a, { title: "환불 안내", chunks: ["환불은 구매한 날부터 7일 안에 받습니다."] });
  const offDoc = await seedDoc(e, a, { title: "옛 환불", chunks: ["환불은 30일 안에 받습니다."], enabled: false });
  const offSource = await seedDoc(e, a, { title: "끈 자료 환불", chunks: ["환불은 60일 안에 받습니다."], sourceEnabled: false, type: "qa", questions: ["환불 기간은?"] });
  const other = await seedDoc(e, b, { title: "환불 안내", chunks: ["환불은 90일 안에 받습니다."], type: "qa", questions: ["환불 기간은?"] });
  await planes(async (s, plane) => {
    const r = await found(s, a, "환불하려면 어떻게 해야 하나요 존재하지않는낱말");
    assert.deepEqual(r.kw, on.chunkIds, plane);
    assert.deepEqual(r.sem, on.chunkIds, plane);
    assert.equal(await s.findExactQa(a, qaKey("환불 기간은?")), null, plane);
    assert.equal(await s.findExactQa(b, qaKey("환불기간은")), other.chunkIds[0], plane);
    const loaded = await s.loadChunks(a, [...other.chunkIds, ...offDoc.chunkIds, ...offSource.chunkIds, ...on.chunkIds]);
    assert.deepEqual(loaded.map((c) => c.chunkId), on.chunkIds, plane);
    assert.deepEqual(loaded[0], { chunkId: on.chunkIds[0], documentId: on.documentId, sourceType: "text", title: "환불 안내", url: null, section: ["환불 안내", "부분 1"], text: "환불은 구매한 날부터 7일 안에 받습니다." });
  });
  // 세션 없는 ctx.db는 정책 때문에 0건이다
  const anon = searchStore(e.ctx.anonDb);
  assert.deepEqual(await found(anon, a, "환불"), { kw: [], sem: [] });
});

test("의미 검색은 다른 에이전트의 조각이 훨씬 많아도 이 에이전트의 조각을 모두 돌려준다. loadChunks는 준 순서를 지킨다", async () => {
  const { e, a, b, planes } = await setup();
  await seedDoc(e, b, { title: "많은 자료", chunks: Array.from({ length: 120 }, (_x, i) => `배송 안내 ${i} 배송비와 배송 기간`) });
  const mine = await seedDoc(e, a, { title: "작은 자료", chunks: Array.from({ length: 5 }, (_x, i) => `주차장 안내 ${i}`) });
  await planes(async (s) => {
    assert.deepEqual((await s.semantic(a, fakeEmbed("배송비와 배송 기간"), 40)).sort((x, y) => x - y), mine.chunkIds);
    const reversed = [...mine.chunkIds].reverse();
    assert.deepEqual((await s.loadChunks(a, reversed)).map((c) => c.chunkId), reversed);
    assert.deepEqual(await s.keyword(a, [], 10), []);
    assert.deepEqual(await s.loadChunks(a, []), []);
  });
});

test("질의어의 따옴표와 역슬래시는 질의 문법을 깨지 못한다", () => {
  assert.equal(tsQueryOf(["환불", "a'b\\c", "''"]), "'환불' | 'abc':*");
  assert.equal(tsQueryOf([]), null);
  assert.deepEqual(fuse([[1, 2, 3], [3, 4]]), [3, 1, 2, 4]);
});

test("근거는 모두 8개, 한 문서에서 3개까지", async () => {
  const { e, a } = await setup();
  for (let d = 0; d < 4; d++) await seedDoc(e, a, { title: `배송 ${d}`, chunks: Array.from({ length: 6 }, (_x, i) => `배송비 안내 ${d}-${i}`) });
  const r = await retrieve({ search: searchStore(e.ctx.system), ai: e.ai.client, agentId: a, question: "배송비" });
  assert.equal(r.evidence.length, ANSWER_EVIDENCE);
  const per = new Map<number, number>();
  for (const c of r.evidence) per.set(c.documentId, (per.get(c.documentId) ?? 0) + 1);
  assert.ok([...per.values()].every((n) => n <= ANSWER_PER_DOC));
});

test("저장한 Q&A와 질문 키가 같으면(공백·문장부호만 다름) 검색이 놓쳐도 근거 1번이다", async () => {
  const { e, a, owner } = await setup();
  for (let d = 0; d < 10; d++) await seedDoc(e, a, { title: `영업 시간 안내 ${d}`, chunks: [`영업 시간 은 오전 부터 입니다 ${d}`] });
  // 본문과 제목에 질문의 낱말이 없어 검색으로는 앞에 오지 않는다
  const qa = await seedDoc(e, a, { type: "qa", title: "QA", chunks: ["zzz qqq"], questions: ["영업 시간은 언제인가요?"] });
  await e.asUser(owner, async (c) => {
    const search = searchStore(c.db);
    const without = await retrieve({ search: { ...search, findExactQa: async () => null }, ai: e.ai.client, agentId: a, question: "영업시간은 언제 인가요" });
    assert.ok(!without.evidence.some((x) => x.chunkId === qa.chunkIds[0]), "검색만으로는 근거 8개에 들지 않는다");
    const r = await retrieve({ search, ai: e.ai.client, agentId: a, question: "  영업시간은,   언제 인가요!! " });
    assert.equal(r.evidence[0].chunkId, qa.chunkIds[0]);
    assert.equal(r.evidence.length, ANSWER_EVIDENCE);
    assert.equal(r.evidence.filter((x) => x.chunkId === qa.chunkIds[0]).length, 1);
  });
});

test("질문 키가 달라도 근거 안에 Q&A가 있으면 가장 앞선 Q&A를 1번으로 옮긴다. 없으면 순서 그대로", async () => {
  const { e, a } = await setup();
  const text = await seedDoc(e, a, { title: "포장 안내", chunks: ["선물 포장 비용 안내입니다. 선물 포장은 무료입니다."] });
  const qa = await seedDoc(e, a, { type: "qa", title: "QA", chunks: ["질문: 상자를 따로 파나요\n답: 포장 상자는 팔지 않습니다."], questions: ["상자를 따로 파나요"] });
  const search = searchStore(e.ctx.system);
  const r = await retrieve({ search, ai: e.ai.client, agentId: a, question: "선물 포장 비용" });
  assert.deepEqual(r.evidence.map((x) => x.chunkId), [qa.chunkIds[0], text.chunkIds[0]]);
  await e.ctx.system.update(core.sources).set({ enabled: false }).where(eq(core.sources.id, qa.sourceId));
  assert.deepEqual((await retrieve({ search, ai: e.ai.client, agentId: a, question: "상자를 따로 파나요" })).evidence.map((x) => x.chunkId), text.chunkIds);
});

test("질문 임베딩이 실패해도 키워드 검색은 돈다", async () => {
  const { e, a } = await setup();
  const d = await seedDoc(e, a, { title: "주차", chunks: ["주차는 두 시간까지 무료입니다."] });
  e.ai.embedError = httpError(500);
  const r = await retrieve({ search: searchStore(e.ctx.system), ai: e.ai.client, agentId: a, question: "주차 무료인가요" });
  assert.equal(r.mode, "keyword");
  assert.ok(r.embedError);
  assert.deepEqual(r.evidence.map((x) => x.chunkId), d.chunkIds);
});

test("재순위가 있으면 그 순서를 쓰고, 429는 한 번만 다시 부르며, 실패하면 융합 순서다", async () => {
  const { e, a } = await setup();
  await seedDoc(e, a, { title: "교환 안내", chunks: ["교환은 7일 안에 됩니다."] });
  await seedDoc(e, a, { title: "교환 비용", chunks: ["교환 배송비는 고객 부담입니다."] });
  const search = searchStore(e.ctx.system), run = () => retrieve({ search, ai: e.ai.client, agentId: a, question: "교환" });
  const base = (await run()).evidence.map((x) => x.chunkId);
  e.ai.client.rerank = async (_q, docs) => docs.map((_d, i) => i).reverse();
  assert.deepEqual((await run()).evidence.map((x) => x.chunkId), [...base].reverse());
  let tries = 0;
  e.ai.client.rerank = async () => { tries++; throw httpError(429); };
  assert.deepEqual((await run()).evidence.map((x) => x.chunkId), base);
  assert.equal(tries, 2);
  tries = 0;
  e.ai.client.rerank = async () => { tries++; throw httpError(503); };
  assert.deepEqual((await run()).evidence.map((x) => x.chunkId), base);
  assert.equal(tries, 1);
});
