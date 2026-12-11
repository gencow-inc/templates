/** D: 자료 목록, 읽은 글 보기, 고치기, 내보내기와 지운 에이전트의 정리 */
import test from "node:test";
import assert from "node:assert/strict";
import { CLEANUP_BATCH, LIST_PAGE, MAX_AGENT_CHARS, MAX_AGENT_SOURCES, MAX_EXTRACT_CHARS, QA_MAX_QUESTIONS, TITLE_MAX } from "../gencow/constants.ts";
import { saveQaSource, uploadFileSource } from "../gencow/actions/sources.ts";
import { AppError } from "../gencow/lib/errors.ts";
import { teamAgent } from "../gencow/lib/data/team.ts";
import { sweepIngestJobs } from "../gencow/lib/data/system.ts";
import { core, eq, fakeEmbed, type Env } from "./harness.ts";
import { chunksOf, docOf, searchable, setup, sourceOf, totalChunks, upload, uploadFail } from "./fixtures/sources.ts";

test("목록: 제목 검색(대소문자 무시, 본문은 찾지 않음), 거르기, 정렬, 쪽 넘김, 수와 한도", async () => {
  const { e, owner, agentId } = await setup();
  const save = async (title: string, body: string) => (await e.run(owner, "source_save_text", { agentId, title, body })).sourceId as number;
  const refund = await save("Refund 안내", "짧은 본문");
  await save("100% 환불_규정", "본문에만 있는 낱말 비밀낱말 " + "길게 ".repeat(50));
  await e.run(owner, "source_save_qa", { agentId, title: "배송 질문", questions: ["언제?", "어디?"], answer: "내일" });
  await upload(e, owner, agentId, "가이드.txt", "가이드 본문");
  let r = await e.run(owner, "source_list", { agentId });
  assert.deepEqual([r.total, r.page, r.pageSize, r.busy, r.learning.status], [4, 1, LIST_PAGE, true, "training"]);
  assert.deepEqual(r.counts, { file: 1, text: 2, qa: 1, web: 0 });
  assert.deepEqual(r.limits, { chars: MAX_AGENT_CHARS, sources: MAX_AGENT_SOURCES });
  assert.deepEqual(Object.keys(r.items[0]).sort(), ["charCount", "detail", "enabled", "error", "errorText", "id", "lastSyncedAt", "status", "title", "type", "updatedAt", "usingOldContent"]);
  assert.equal((await e.run(owner, "source_list", { agentId, status: "processing" })).total, 4, "읽기 중은 줄에 선 것도 본다");
  await e.drain();
  r = await e.run(owner, "source_list", { agentId, sort: "size" });
  assert.equal(r.items[0].title, "100% 환불_규정");
  assert.equal(r.charTotal, r.items.reduce((n: number, x: any) => n + x.charCount, 0));
  assert.deepEqual(r.items.find((x: any) => x.type === "qa").detail, { questions: 2 });
  assert.deepEqual(r.items.find((x: any) => x.type === "file").detail, { filename: "가이드.txt", sizeBytes: Buffer.byteLength("가이드 본문") });
  const titles = async (input: object) => (await e.run(owner, "source_list", { agentId, ...input })).items.map((x: any) => x.title);
  assert.deepEqual(await titles({ q: "refund" }), ["Refund 안내"]);
  assert.deepEqual(await titles({ q: "%" }), ["100% 환불_규정"], "%와 _는 글자다");
  assert.deepEqual(await titles({ q: "_" }), ["100% 환불_규정"]);
  assert.deepEqual(await titles({ q: "비밀낱말" }), []);
  assert.deepEqual(await titles({ type: "qa" }), ["배송 질문"]);
  assert.deepEqual(await titles({ status: "failed" }), []);
  assert.deepEqual(await titles({ sort: "title" }), (await titles({})).sort((a: string, b: string) => (a < b ? -1 : 1)));
  e.ctx.state.clock += 1_000;
  await e.run(owner, "source_set_enabled", { agentId, sourceId: refund, enabled: false });
  assert.equal((await titles({}))[0], "Refund 안내", "기본은 최근에 고친 순");
  for (let i = 0; i < LIST_PAGE; i++) await save(`더미 ${i}`, "x");
  const p2 = await e.run(owner, "source_list", { agentId, page: 2 });
  assert.deepEqual([p2.total, p2.items.length, p2.counts.text], [LIST_PAGE + 4, 4, LIST_PAGE + 2]);
});

test("읽은 글 보기와 편집 값. 다른 에이전트의 자료는 없는 것이다", async () => {
  const { e, owner, agentId } = await setup();
  const text = (await e.run(owner, "source_save_text", { agentId, title: "  글  ", body: "# 제목\r\n본문\u0000" })).sourceId;
  const qa = (await e.run(owner, "source_save_qa", { agentId, title: "큐", questions: ["첫 질문", "첫 질문", " 둘째\n질문 "], answer: "  답  " })).sourceId;
  const file = (await upload(e, owner, agentId, "파일.txt", "파일 본문")).sourceId;
  assert.equal((await e.run(owner, "source_get", { agentId, sourceId: file })).documents[0].content, "");
  await e.drain();
  const t = await e.run(owner, "source_get", { agentId, sourceId: text });
  assert.deepEqual([t.title, t.type, t.status, t.edit], ["글", "text", "ready", { body: "# 제목\n본문" }]);
  assert.deepEqual(Object.keys(t.documents[0]).sort(), ["charCount", "content", "errorCode", "id", "status", "title", "url"]);
  assert.ok(t.createdAt && t.updatedAt);
  assert.deepEqual((await e.run(owner, "source_get", { agentId, sourceId: qa })).edit, { questions: ["첫 질문", "둘째 질문"], answer: "답" });
  const f = await e.run(owner, "source_get", { agentId, sourceId: file });
  assert.deepEqual([f.edit, f.documents[0].content], [null, "파일 본문"]);
  const other = (await e.run(owner, "agent_create", { name: "남", template: "blank" })).agentId;
  for (const name of ["source_get", "source_export", "source_retry"]) assert.equal(await e.fail(owner, name, { agentId: other, sourceId: text }), "NOT_FOUND", name);
  assert.equal(await e.fail(owner, "source_rename", { agentId: other, sourceId: text, title: "x" }), "NOT_FOUND");
  assert.equal(await e.fail(owner, "source_save_text", { agentId: other, sourceId: text, title: "x", body: "y" }), "NOT_FOUND");
  assert.equal(await e.fail(owner, "source_save_text", { agentId, sourceId: qa, title: "x", body: "y" }), "NOT_FOUND", "종류가 다르다");
});

test("글과 Q&A의 입력 검사. saveQaSource는 같은 규칙으로 만들고 고친다", async () => {
  const { e, owner, agentId } = await setup();
  const bad = async (name: string, input: object) => assert.equal(await e.fail(owner, name, { agentId, ...input }), "VALIDATION_FAILED", JSON.stringify(input).slice(0, 80));
  await bad("source_save_text", { title: " ", body: "본문" });
  await bad("source_save_text", { title: "가".repeat(TITLE_MAX + 1), body: "본문" });
  await bad("source_save_text", { title: "t", body: "  \n " });
  await bad("source_save_text", { title: "t", body: "a".repeat(MAX_EXTRACT_CHARS + 1) });
  await bad("source_save_qa", { title: "t", questions: [" "], answer: "a" });
  await bad("source_save_qa", { title: "t", questions: Array.from({ length: QA_MAX_QUESTIONS + 1 }, (_x, i) => `q${i}`), answer: "a" });
  await bad("source_save_qa", { title: "t", questions: ["q"], answer: " " });
  assert.equal((await e.ctx.system.select().from(core.sources)).length, 0);
  const actor = await e.actor(owner);
  const call = (input: Parameters<typeof saveQaSource>[3]) => e.asUser(owner, async (c) => saveQaSource(c, actor, (await teamAgent(c, actor, agentId, "source.write")).id, input));
  const { sourceId } = await call({ title: "고친 답", questions: ["영업시간?"], answer: "9시부터" });
  await e.drain();
  assert.deepEqual(await call({ sourceId, title: "고친 답", questions: ["영업시간?"], answer: "10시부터" }), { sourceId });
  await e.drain();
  assert.deepEqual(await searchable(e, agentId), ["영업시간?\n\n10시부터"]);
});

test("긴 Q&A는 조각마다 질문이 앞에 오고, 임베딩 입력도 질문으로 시작한다", async () => {
  const { e, owner, agentId } = await setup();
  const answer = Array.from({ length: 150 }, (_x, i) => `${i}단계: 담당자에게 신청서를 보낸다.`).join("\n\n");
  const { sourceId } = await e.run(owner, "source_save_qa", { agentId, title: "긴 답", questions: ["환불 절차는?"], answer });
  await e.drain();
  const cs = await chunksOf(e, sourceId);
  assert.ok(cs.length > 1 && cs.every((c) => c.text.startsWith("환불 절차는?\n\n")));
  assert.ok(e.ai.embedCalls.flat().every((x) => x.startsWith("환불 절차는?")));
  assert.deepEqual((await docOf(e, sourceId)).qaKeys, ["환불절차는"]);
});

/** 따옴표와 칸 안 줄바꿈을 아는 작은 CSV 읽기 */
function parseCsv(s: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\r" && s[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += c;
  }
  return rows;
}

test("내보내기: 파일은 뽑은 글, 글은 md, Q&A는 CSV(수식이 되지 않는다), 웹은 안 됨. 감사 기록", async () => {
  const { e, owner, agentId } = await setup();
  const file = (await upload(e, owner, agentId, "보고 서.csv", "이름,부서")).sourceId;
  const text = (await e.run(owner, "source_save_text", { agentId, title: "a/b: 글", body: "# 본문" })).sourceId;
  const qa = (await e.run(owner, "source_save_qa", { agentId, title: "=HYPERLINK(\"http://x\")", questions: ["+1은?", "@cmd \"인용\""], answer: "-2+3, 다음 줄\n=SUM(A1)" })).sourceId;
  assert.equal(await e.fail(owner, "source_export", { agentId, sourceId: file }), "EXPORT_UNSUPPORTED", "아직 읽은 글이 없다");
  await e.drain();
  assert.deepEqual(await e.run(owner, "source_export", { agentId, sourceId: file }), { filename: "보고 서.txt", mime: "text/plain;charset=utf-8", content: "이름,부서" });
  assert.deepEqual(await e.run(owner, "source_export", { agentId, sourceId: text }), { filename: "a b 글.md", mime: "text/markdown;charset=utf-8", content: "# 본문" });
  const out = await e.run(owner, "source_export", { agentId, sourceId: qa });
  assert.ok(out.filename.endsWith(".csv") && !/[\\/:*?"<>|]/.test(out.filename));
  assert.ok(out.content.startsWith("﻿"));
  const [head, row] = parseCsv(out.content.slice(1));
  assert.deepEqual(head, ["번호", "제목", "질문", "답"]);
  assert.deepEqual(row, [String(qa), "'=HYPERLINK(\"http://x\")", "'+1은?\n@cmd \"인용\"", "'-2+3, 다음 줄\n=SUM(A1)"]);
  assert.ok(row.every((c) => !/^[=+\-@\t\r\n]/.test(c)));
  const [web] = await e.ctx.system.insert(core.sources).values({ agentId, type: "web", title: "웹", status: "ready" }).returning();
  assert.equal(await e.fail(owner, "source_export", { agentId, sourceId: web.id }), "EXPORT_UNSUPPORTED");
  const audits = (await e.ctx.system.select().from(core.auditEvents)).filter((a: any) => a.type === "source.export");
  assert.deepEqual(audits.map((a: any) => a.targetId), [file, text, qa].map(String));
  assert.ok(!JSON.stringify(audits).includes("SUM"));
});

async function bulkData(e: Env, agentId: number, n: number) {
  const [s] = await e.ctx.system.insert(core.sources).values({ agentId, type: "file", title: "많음", status: "ready" }).returning();
  const key = await e.ctx.storage.storeBuffer(Buffer.from("x"), "x.txt");
  const [d] = await e.ctx.system.insert(core.documents).values({ agentId, sourceId: s.id, title: "많음", status: "ready", storageKey: key }).returning();
  await e.ctx.system.insert(core.chunks).values(Array.from({ length: n }, (_x, i) => ({ agentId, documentId: d.id, ordinal: i, sectionRef: { path: [], start: 0, end: 1 }, text: "t", tsv: "'t'", embedding: fakeEmbed("t") })));
  const [v] = await e.ctx.system.insert(core.visitors).values({}).returning();
  const [c] = await e.ctx.system.insert(core.conversations).values({ agentId, visitorId: v.id, channel: "chat" }).returning();
  await e.ctx.system.insert(core.messages).values({ agentId, conversationId: c.id, role: "visitor", seq: 1, content: "q" });
  await e.ctx.system.insert(core.blocks).values({ agentId, kind: "ip", value: "h" });
  await e.ctx.system.insert(core.usageDaily).values({ agentId, date: "2026-01-01", answers: 3 });
}
const remaining = async (e: Env, agentId: number) => {
  const out: Record<string, number> = {};
  for (const t of ["sources", "documents", "chunks", "conversations", "messages", "blocks", "usage_daily"]) {
    out[t] = (await e.pg.query<{ n: number }>(`select count(*)::int n from ${t} where agent_id = ${agentId}`)).rows[0].n;
  }
  return out;
};

test("지운 에이전트의 정리: 자료, 파일, 대화, 차단을 묶음으로 지우고 이름 행과 사용량은 남긴다", async () => {
  const { e, owner, agentId } = await setup();
  const other = (await e.run(owner, "agent_create", { name: "남", template: "blank" })).agentId;
  await bulkData(e, agentId, CLEANUP_BATCH * 2 + 50);
  await bulkData(e, other, 3);
  const kept = await remaining(e, other);
  await e.run(owner, "agent_delete", { agentId, confirmName: "안내" });
  await e.drain();
  assert.deepEqual(await remaining(e, agentId), { sources: 0, documents: 0, chunks: 0, conversations: 0, messages: 0, blocks: 0, usage_daily: 1 });
  assert.deepEqual(await remaining(e, other), kept);
  assert.equal(e.ctx.storage.files.size, 1);
  assert.equal((await e.ctx.system.select().from(core.agents).where(eq(core.agents.id, agentId)))[0].name, "안내");
  const [job] = (await e.ctx.system.select().from(core.ingestJobs)).filter((j: any) => j.kind === "agent_cleanup");
  assert.equal(job.state, "done");
  // 지우지 않은 에이전트에 정리 작업이 들어와도 아무것도 지우지 않는다
  await e.ctx.system.insert(core.ingestJobs).values({ agentId: other, kind: "agent_cleanup", dedupe: "x" });
  const { runJobTick } = await import("../gencow/lib/data/system.ts");
  await runJobTick(e.ctx.anon, {});
  assert.deepEqual(await remaining(e, other), kept);
  assert.equal(await totalChunks(e), 3);
});

test("안전망: 정리 작업이 사라진 지운 에이전트에는 작업을 다시 넣는다", async () => {
  const { e, owner, agentId } = await setup();
  await bulkData(e, agentId, 2);
  await e.run(owner, "agent_delete", { agentId, confirmName: "안내" });
  await e.ctx.system.delete(core.ingestJobs);
  e.ctx.queue.length = 0;
  assert.equal((await sweepIngestJobs(e.ctx.anon) as any).cleanups, 1);
  await e.drain();
  assert.equal(await totalChunks(e), 0);
});

test("다시 읽기: 읽은 글이 없는 파일은 원본에서 다시 읽는다. 원본이 사라졌으면 실패로 남긴다", async () => {
  const { e, owner, agentId } = await setup();
  const id = (await upload(e, owner, agentId, "원본.txt", "원본 본문")).sourceId;
  const files = new Map(e.ctx.storage.files);
  e.ctx.storage.files.clear();
  await e.drain();
  assert.deepEqual([(await sourceOf(e, id)).status, (await sourceOf(e, id)).error], ["failed", "missing_file"]);
  for (const [k, v] of files) e.ctx.storage.files.set(k, v);
  await e.run(owner, "source_retry", { agentId, sourceId: id });
  await e.drain();
  assert.deepEqual([(await sourceOf(e, id)).status, await searchable(e, agentId)], ["ready", ["원본 본문"]]);
});

test("같은 올리기 번호로 다시 올리면 자료를 새로 만들지 않고 앞의 것을 돌려준다(응답을 잃은 뒤의 다시 시도)", async () => {
  const { e, owner, agentId } = await setup();
  const actor = await e.actor(owner);
  // 내용이 같으면 같은 파일로 건너뛰므로, 다른 번호의 경우는 내용을 바꾼다
  const send = (key: unknown, body = "규정 본문") => e.asUser(owner, (c) => uploadFileSource(c, actor, agentId, new File([body], "규정.txt"), key)) as Promise<any>;
  const first = await send("k-1234567890");
  const again = await send("k-1234567890", "응답을 잃은 뒤 바뀐 본문");
  assert.deepEqual([again.sourceId, again.reused, first.reused], [first.sourceId, true, undefined]);
  const other = await send("k-0987654321", "규정 본문 2");
  assert.notEqual(other.sourceId, first.sourceId, "다른 번호는 다른 자료다");
  const none = await send(undefined, "규정 본문 3");
  assert.notEqual(none.sourceId, first.sourceId, "번호가 없으면 예전처럼 새로 만든다");
  const rows = await e.ctx.system.select().from(core.sources).where(eq(core.sources.agentId, agentId));
  assert.equal(rows.length, 3);
  for (const bad of ["짧", "a b c d e f g h", "x".repeat(65)]) {
    const code = await send(bad).then(() => null, (err) => (err instanceof AppError ? err.code : String(err)));
    assert.equal(code, "VALIDATION_FAILED", bad);
  }
  // 다른 에이전트의 같은 번호는 이 에이전트의 자료를 돌려주지 않는다
  const otherAgent = (await e.run(owner, "agent_create", { name: "다른", template: "blank" })).agentId;
  const there = await e.asUser(owner, (c) => uploadFileSource(c, actor, otherAgent, new File(["다른 본문"], "규정.txt"), "k-1234567890"));
  assert.notEqual(there.sourceId, first.sourceId);
});

test("이미 있는 파일을 다시 올리면 자료를 만들지 않고 앞의 것을 알린다. 한도보다 먼저 본다", async () => {
  const { e, owner, agentId } = await setup();
  const rows = async () => (await e.ctx.system.select().from(core.sources).where(eq(core.sources.agentId, agentId))).length;
  const first: any = await upload(e, owner, agentId, "규정.txt", "규정 본문");
  assert.equal(first.status, "queued");
  assert.equal((await sourceOf(e, first.sourceId)).config.sha256?.length, 64);
  const filesBefore = e.ctx.storage.files.size;
  // 이름이 달라도 내용이 같으면 같은 파일이다. 새로 저장한 원본도 남기지 않는다
  const renamed: any = await upload(e, owner, agentId, "규정 사본.txt", "규정 본문");
  assert.deepEqual([renamed.status, renamed.sourceId, renamed.title], ["duplicate", first.sourceId, "규정"]);
  assert.deepEqual([await rows(), e.ctx.storage.files.size], [1, filesBefore]);
  // 이름이 같아도 내용이 다르면 새 자료다
  const changed: any = await upload(e, owner, agentId, "규정.txt", "고친 규정 본문");
  assert.equal(changed.status, "queued");
  // 해시를 저장하기 전에 올린 파일은 이름과 크기로 본다
  await e.ctx.system.update(core.sources).set({ config: { filename: "옛 파일.txt", sizeBytes: 9, ext: "txt" } }).where(eq(core.sources.id, changed.sourceId));
  const legacy: any = await upload(e, owner, agentId, "옛 파일.txt", "123456789");
  assert.deepEqual([legacy.status, legacy.sourceId], ["duplicate", changed.sourceId]);
  // 읽지 못한 자료와 같은 파일은 다시 올릴 수 있다
  await e.ctx.system.update(core.sources).set({ status: "failed", error: "convert_failed" }).where(eq(core.sources.id, first.sourceId));
  const again: any = await upload(e, owner, agentId, "규정.txt", "규정 본문");
  assert.equal(again.status, "queued");
  assert.notEqual(again.sourceId, first.sourceId);
  // 한도에 닿아도 이미 있는 파일은 한도 오류가 아니라 "이미 있음"이다
  await e.ctx.system.update(core.sources).set({ charCount: MAX_AGENT_CHARS }).where(eq(core.sources.id, changed.sourceId));
  const full: any = await upload(e, owner, agentId, "규정.txt", "규정 본문");
  assert.deepEqual([full.status, full.sourceId], ["duplicate", again.sourceId]);
  assert.equal(await uploadFail(e, owner, agentId, "새 파일.txt", "새 본문"), "QUOTA_EXCEEDED");
  // 다른 에이전트의 같은 파일은 상관없다
  const otherAgent = (await e.run(owner, "agent_create", { name: "다른", template: "blank" })).agentId;
  assert.equal(((await upload(e, owner, otherAgent, "규정.txt", "규정 본문")) as any).status, "queued");
});
