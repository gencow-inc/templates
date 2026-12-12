/** D: 올리기에서 색인까지, 거절, 중단과 재개, 다시 읽기, 검색에서 빠지기, 늦은 작업, 글자 한도, HWPX 변환. S2, S3, S22 */
import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_CHAR_LIMIT_MAX, AGENT_CHAR_LIMIT_MIN, CONVERT_TIMEOUT_MS, JOB_BACKOFF_SEC, LEASE_MS, MAX_AGENT_CHARS, MAX_AGENT_SOURCES, MAX_DOC_ATTEMPTS, MAX_EXTRACT_CHARS, MAX_FILE_BYTES, MAX_JOB_FAILURES } from "../gencow/constants.ts";
import { runJobTick, runConvertDocument, sweepIngestJobs } from "../gencow/lib/data/system.ts";
import { fileUpload } from "../gencow/uploads.ts";
import { uploadFileSource } from "../gencow/actions/sources.ts";
import "../gencow/convert.ts";
import { core, eq, fakeEmbed, httpError, type Env } from "./harness.ts";
import { makeDocx, makePdf, makePptx, makeXlsx } from "./fixtures/files.ts";
import { chunksOf, docOf, jobsOf, searchable, setup, sourceOf, totalChunks, upload, uploadFail } from "./fixtures/sources.ts";

const sections = (n: number, word = "항목") => Array.from({ length: n }, (_x, i) => `## ${word} ${i}\n\n${i}번째 ${word}의 설명이다.`).join("\n\n");
const saveText = (e: Env, userId: string, agentId: number, title: string, body: string, sourceId?: number) =>
  e.run(userId, "source_save_text", { agentId, title, body, ...(sourceId ? { sourceId } : {}) }).then((r) => r.sourceId as number);

test("지원하는 형식의 파일은 ready가 된다: 글 파일은 앱이 읽고 문서는 변환을 지난다", async () => {
  const { e, owner, agentId, wf } = await setup();
  // 변환의 가짜: 문서마다 정해 둔 글을 돌려준다. 실제 변환의 결과는 dev에서 본다
  const converted: Record<string, string> = { "refund.pdf": "Refund requests are accepted within seven days of delivery.", "보고.docx": "분기 보고서 본문", "매출.XLSX": "## 매출\n\n| 월 | 금액 |\n| --- | --- |\n| 1월 | 100 |", "발표.pptx": "## 발표\n\n로드맵: 하반기 계획", "공문.hwp": "## 공문\n\n납품 기한은 6월 말이다." };
  wf.convert = async (i) => ({ markdown: converted[i.filename] });
  const files: [string, string | Uint8Array, string][] = [
    ["안내.txt", "사무실 이전은 3월이다.", "이전"], ["출장.md", "# 출장 규정\n\n출장비는 다음 달 10일에 정산한다.", "정산"], ["명단.csv", "이름,부서\n도윤,재무", "도윤"],
    ["refund.pdf", makePdf(["Refund requests are accepted within seven days of delivery."]), "Refund"], ["보고.docx", makeDocx(["분기 보고서 본문"]), "보고서"],
    ["매출.XLSX", makeXlsx({ 매출: [["월", "금액"], ["1월", 100]] }), "1월"], ["발표.pptx", makePptx([["로드맵", "하반기 계획"]]), "로드맵"],
    // 바이너리 HWP는 만들 수 없어 내용 없는 바이트를 올린다. 앱은 확장자만 보고 변환으로 보낸다
    ["공문.hwp", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), "납품"],
  ];
  const ids: number[] = [];
  for (const [name, body] of files) {
    const r = await upload(e, owner, agentId, name, body);
    assert.equal(r.status, "queued");
    ids.push(r.sourceId);
  }
  await e.drain();
  for (const [i, [name, , word]] of files.entries()) {
    const s = await sourceOf(e, ids[i]), d = await docOf(e, ids[i]), cs = await chunksOf(e, ids[i]);
    assert.deepEqual([s.status, s.error, d.status, d.errorCode], ["ready", null, "ready", null], name);
    assert.ok(s.charCount > 0 && s.charCount === d.charCount && s.lastSyncedAt && d.contentHash && d.content, name);
    assert.ok(cs.length > 0 && cs.every((c) => c.agent_id === agentId && c.dims === 1536), name);
    assert.ok(cs.some((c) => c.text.includes(word)), name);
    assert.equal(s.title, name.replace(/\.[A-Za-z]+$/, ""));
  }
  assert.match((await chunksOf(e, ids[1]))[0].tsv, /'출장':\d+A/, "제목 토큰에 무게 A");
  assert.equal(e.ctx.storage.files.size, files.length);
  const list = await e.run(owner, "source_list", { agentId });
  assert.deepEqual(wf.calls.map((c) => c.filename).sort(), Object.keys(converted).sort(), "글 파일은 변환에 보내지 않는다");
  assert.equal(list.busy, false);
  assert.deepEqual([list.learning.status, list.counts.file, list.sourceCount], ["trained", 8, 8]);
  assert.ok((await jobsOf(e, ids[0])).every((j: any) => j.state === "done"));
});

test("표의 모든 행이 검색 대상이 되고, 읽지 않은 것이 있는 파일은 목록과 상세가 알린다", async () => {
  const { e, owner, agentId, wf } = await setup();
  const table = ["| 품목 | 값 |", "| --- | --- |", ...Array.from({ length: 450 }, (_x, i) => `| 품목${i}번 | ${i * 10} |`)].join("\n");
  wf.convert = async (i) => (i.filename.endsWith(".pdf") ? { markdown: "약관의 본문이다. ".repeat(10), warnings: ["[HIDDEN_TEXT_FILTERED] 7개 머리글/바닥글 요소 제거됨"] } : { markdown: table });
  const sheet = (await upload(e, owner, agentId, "가격표.xlsx", makeXlsx({ 가격: [["월"]] }))).sourceId;
  const filtered = (await upload(e, owner, agentId, "약관.pdf", makePdf(["x"]))).sourceId;
  const long = (await upload(e, owner, agentId, "긴 글.txt", "긴 글의 한 줄이다.\n".repeat(Math.ceil(MAX_EXTRACT_CHARS / 12) + 10))).sourceId;
  await e.drain();
  const indexed = (await chunksOf(e, sheet)).map((c) => c.text).join("\n");
  assert.ok(indexed.includes("| 품목0번 | 0 |") && indexed.includes("| 품목449번 | 4490 |"));
  const list = await e.run(owner, "source_list", { agentId });
  const detail = (id: number) => list.items.find((x: any) => x.id === id).detail;
  assert.deepEqual([detail(sheet).truncatedAt, detail(long).truncatedAt, detail(filtered).removedParts], [undefined, MAX_EXTRACT_CHARS, 7]);
  assert.equal((await e.run(owner, "source_get", { agentId, sourceId: filtered })).removedParts, 7);
  assert.equal((await e.run(owner, "source_get", { agentId, sourceId: long })).truncatedAt, MAX_EXTRACT_CHARS);
});

test("올린 자리에서 거절: 지원하지 않는 형식, 10MB 초과, 빈 파일, 권한 없음. 파일도 행도 남지 않는다", async () => {
  const { e, owner, agentId } = await setup();
  for (const n of ["사진.png", "옛문서.doc", "page.html", "압축.zip", "확장자없음"]) assert.equal(await uploadFail(e, owner, agentId, n, "x"), "FILE_TYPE_UNSUPPORTED", n);
  assert.equal(await uploadFail(e, owner, agentId, "큰.txt", new Uint8Array(MAX_FILE_BYTES + 1)), "FILE_TOO_LARGE");
  assert.equal(await uploadFail(e, owner, agentId, "빈.txt", ""), "FILE_EMPTY");
  assert.equal(await uploadFail(e, await e.member(), agentId, "a.txt", "본문"), "PERMISSION_DENIED");
  assert.equal(await uploadFail(e, owner, 9999, "a.txt", "본문"), "NOT_FOUND");
  assert.equal(e.ctx.storage.files.size, 0);
  assert.equal((await e.ctx.system.select().from(core.sources)).length, 0);
});

test("files.upload procedure: 성공과 실패의 응답 모양", async () => {
  const { e, owner, agentId } = await setup();
  const call = (userId: string, name: string, body: string): Promise<any> => e.asUser(userId, (c) => (fileUpload as any).handler(c, { file: new File([body], name), agentId }));
  const ok = await call(owner, "a.txt", "본문");
  assert.equal(ok.ok, true); assert.ok(ok.requestId); assert.equal(ok.result.status, "queued"); assert.ok(ok.result.sourceId);
  const bad = await call(owner, "a.exe", "본문");
  assert.deepEqual([bad.ok, bad.error.code], [false, "FILE_TYPE_UNSUPPORTED"]);
  const none = await (fileUpload as any).handler(e.ctx.session, { file: new File(["x"], "a.txt"), agentId });
  assert.equal(none.error.code, "AUTH_REQUIRED");
});

test("글자를 읽지 못하는 파일은 실패 줄이 된다: 스캔 PDF, 공백뿐인 글, 손상 파일. AI를 부르지 않는다", async () => {
  const { e, owner, agentId, wf } = await setup();
  wf.convert = async (i) => {
    if (i.filename.endsWith(".pdf")) return { markdown: "-- 1 of 3 --\n\n-- 2 of 3 --\n\n-- 3 of 3 --", providerTrace: { provider: "local_text" } };
    throw Object.assign(new Error('kordoc convert server returned 415: {"error":{"code":"UNSUPPORTED_FORMAT"}}'), { code: "DOCUMENT_PROVIDER_ERROR" });
  };
  const scan = (await upload(e, owner, agentId, "스캔본.pdf", makePdf(["", "", ""]))).sourceId;
  const blank = (await upload(e, owner, agentId, "공백.txt", "  \n\n ")).sourceId;
  const broken = (await upload(e, owner, agentId, "손상.pptx", "zip이 아니다")).sourceId;
  e.ai.reset();
  await e.drain();
  assert.equal(e.ai.total, 0);
  for (const [id, code] of [[scan, "unreadable_pdf"], [blank, "empty"], [broken, "corrupt"]] as const) {
    const d = await docOf(e, id);
    assert.deepEqual([(await sourceOf(e, id)).status, (await sourceOf(e, id)).error, d.attempts], ["failed", code, 1], "다시 해도 같은 실패는 한 번에 닫는다");
  }
  const item = (await e.run(owner, "source_list", { agentId, status: "failed" })).items.find((x: any) => x.id === scan);
  assert.equal(item.errorText, "글자를 읽지 못했습니다. 스캔한 문서일 수 있습니다");
  assert.equal(item.usingOldContent, false);
  assert.equal(await totalChunks(e), 0);
});

test("색인 중간에 실행이 끊겨도, 다시 돌면 조각이 중복 없이 끝난다(S3)", async () => {
  const { e, owner, agentId } = await setup();
  const id = await saveText(e, owner, agentId, "긴 글", sections(260));
  // 1) 임베딩을 받는 동안 임대가 끝난다(실행이 멈췄다가 늦게 돌아온 것). 아무것도 쓰지 못한다
  e.ctx.ai.embed = async (texts: string[]) => { e.ctx.state.clock += LEASE_MS + 1_000; return texts.map(fakeEmbed); };
  const first = await runJobTick(e.ctx.anon, {});
  assert.equal(first.stopped, "lease_lost");
  assert.equal(await totalChunks(e), 0);
  assert.equal((await docOf(e, id)).status, "pending");
  // 2) 둘째 insert 묶음에서 쓰기가 실패한다: 첫 묶음도 되돌려진다. 같은 작업이 다시 시도해 끝낸다
  let calls = 0;
  e.ctx.ai.embed = async (texts: string[]) => (++calls === 1 ? texts.map((x, i) => (i === 150 ? [1, 2, 3] : fakeEmbed(x))) : texts.map(fakeEmbed));
  await runJobTick(e.ctx.anon, {});
  assert.equal(calls, 2);
  const cs = await chunksOf(e, id);
  assert.deepEqual(cs.map((c) => c.ordinal), Array.from({ length: 260 }, (_x, i) => i));
  const d = await docOf(e, id);
  assert.deepEqual([d.status, d.attempts, (await sourceOf(e, id)).status], ["ready", 3, "ready"]);
  // 3) 같은 작업이 한 번 더 돌아도 결과가 같다
  await e.drain();
  assert.equal(await totalChunks(e), 260);
});

test("다시 읽는 동안과 다시 읽기가 실패한 뒤에는 옛 조각이 남아 답한다. Q&A의 질문 키도 옛 것이다", async () => {
  const { e, owner, agentId } = await setup();
  const id = (await e.run(owner, "source_save_qa", { agentId, title: "환불", questions: ["환불은 어떻게?", "  ", "???"], answer: "옛 답: 7일 안에 신청" })).sourceId;
  await e.drain();
  const before = await docOf(e, id);
  assert.deepEqual(before.qaKeys, ["환불은어떻게"]);
  await e.run(owner, "source_save_qa", { agentId, sourceId: id, title: "환불", questions: ["반품은 어떻게?"], answer: "새 답: 14일 안에 신청" });
  let row = (await e.run(owner, "source_list", { agentId })).items[0];
  assert.deepEqual([row.status, row.usingOldContent], ["queued", true]);
  assert.equal(await e.fail(owner, "source_save_qa", { agentId, sourceId: id, title: "환불", questions: ["q"], answer: "a" }), "SOURCE_BUSY");
  assert.equal(await e.fail(owner, "source_rename", { agentId, sourceId: id, title: "다른 이름" }), "SOURCE_BUSY");
  assert.equal(await e.fail(owner, "source_retry", { agentId, sourceId: id }), "SOURCE_BUSY");
  e.ai.embedError = httpError(500);
  await e.drain();
  row = (await e.run(owner, "source_list", { agentId })).items[0];
  assert.deepEqual([row.status, row.error, row.usingOldContent, row.charCount], ["failed", "embed_failed", true, before.charCount]);
  const d = await docOf(e, id);
  assert.deepEqual([d.status, d.attempts, d.qaKeys, d.contentHash], ["failed", MAX_DOC_ATTEMPTS, before.qaKeys, before.contentHash]);
  assert.match((await searchable(e, agentId)).join(), /옛 답/);
  // 다시 읽기가 성공하면 통째로 바뀐다
  e.ai.embedError = null;
  await e.run(owner, "source_retry", { agentId, sourceId: id });
  await e.drain();
  assert.deepEqual(await searchable(e, agentId), ["반품은 어떻게?\n\n새 답: 14일 안에 신청"]);
  assert.deepEqual((await docOf(e, id)).qaKeys, ["반품은어떻게"]);
  row = (await e.run(owner, "source_list", { agentId })).items[0];
  assert.deepEqual([row.status, row.error, row.usingOldContent], ["ready", null, false]);
  // 내용이 같으면 다시 읽어도 임베딩하지 않는다
  e.ai.reset();
  await e.run(owner, "source_retry", { agentId, sourceId: id });
  await e.drain();
  assert.deepEqual([e.ai.embedCalls.length, (await sourceOf(e, id)).status, await totalChunks(e)], [0, "ready", 1]);
});

test("임베딩 입력은 Q&A면 질문으로 시작한다. 제목을 바꾸면 다시 색인한다", async () => {
  const { e, owner, agentId } = await setup();
  const qa = (await e.run(owner, "source_save_qa", { agentId, title: "배송 안내", questions: ["배송은 언제 와요?"], answer: "이틀 걸려요" })).sourceId;
  const text = await saveText(e, owner, agentId, "옛제목", "본문이다");
  await e.drain();
  const inputs = e.ai.embedCalls.flat();
  assert.ok(inputs.includes("배송은 언제 와요?\n\n이틀 걸려요"));
  assert.ok(inputs.includes("옛제목\n본문이다"));
  e.ai.reset();
  await e.run(owner, "source_rename", { agentId, sourceId: text, title: "새제목" });
  await e.drain();
  assert.deepEqual(e.ai.embedCalls, [["새제목\n본문이다"]]);
  assert.match((await chunksOf(e, text))[0].tsv, /'새제':\d+A/);
  assert.equal((await docOf(e, text)).title, "새제목");
  assert.equal((await sourceOf(e, qa)).status, "ready");
});

test("AI 크레딧 부족은 문서의 시도로 세지 않고 작업을 멈춘다. 크레딧이 돌아오면 이어 읽는다", async () => {
  const { e, owner, agentId } = await setup();
  const id = await saveText(e, owner, agentId, "대기", "크레딧이 돌아오면 색인될 글");
  e.ai.embedError = httpError(402);
  await e.drain();
  let d = await docOf(e, id), s = await sourceOf(e, id);
  assert.deepEqual([d.status, d.attempts, d.errorCode, s.status, s.error], ["pending", 0, "credit", "failed", "credit"]);
  let [job] = await jobsOf(e, id);
  assert.deepEqual([job.state, job.lastError, job.failures], ["running", "credit", 1]);
  assert.equal((await e.ctx.system.select().from(core.settings))[0].aiPausedReason, "credit");
  e.ai.embedError = null;
  e.ctx.state.clock += JOB_BACKOFF_SEC[0] * 1000 + 1_000;
  await runJobTick(e.ctx.anon, { jobId: job.id });
  d = await docOf(e, id); s = await sourceOf(e, id); [job] = await jobsOf(e, id);
  assert.deepEqual([d.status, s.status, s.error, job.state], ["ready", "ready", null, "done"]);
  assert.equal((await e.ctx.system.select().from(core.settings))[0].aiPausedReason, null);
  // 작업이 다섯 번 실패해 끝나도 자료는 실패로 남고 다시 읽을 수 있다
  const other = await saveText(e, owner, agentId, "둘째", "둘째 글");
  e.ai.embedError = httpError(402);
  for (let i = 0; i < MAX_JOB_FAILURES; i++) { await runJobTick(e.ctx.anon, {}); e.ctx.state.clock += 3_600_000 + 1_000; }
  assert.deepEqual([(await jobsOf(e, other))[0].state, (await sourceOf(e, other)).status, (await docOf(e, other)).attempts], ["failed", "failed", 0]);
  e.ai.embedError = null; e.ctx.queue.length = 0;
  await e.run(owner, "source_retry", { agentId, sourceId: other });
  await e.drain();
  assert.equal((await sourceOf(e, other)).status, "ready");
});

test("지운 자료와 끈 자료는 같은 트랜잭션에서 검색에서 빠진다. 파일도 지운다", async () => {
  const { e, owner, agentId } = await setup();
  const file = (await upload(e, owner, agentId, "파일.txt", "파일의 본문")).sourceId;
  const text = await saveText(e, owner, agentId, "글", "글의 본문");
  const other = (await e.run(owner, "agent_create", { name: "남", template: "blank" })).agentId;
  const theirs = await saveText(e, owner, other, "남의 글", "남의 본문");
  await e.drain();
  assert.deepEqual(await searchable(e, agentId), ["파일의 본문", "글의 본문"]);
  await e.run(owner, "source_set_enabled", { agentId, sourceId: text, enabled: false });
  assert.deepEqual(await searchable(e, agentId), ["파일의 본문"]);
  await e.run(owner, "source_set_enabled", { agentId, sourceId: text, enabled: true });
  assert.equal((await searchable(e, agentId)).length, 2);
  assert.equal(await e.fail(owner, "source_set_enabled", { agentId, sourceId: theirs, enabled: false }), "NOT_FOUND");
  assert.deepEqual(await e.run(owner, "source_delete", { agentId, sourceIds: [file, text, theirs] }), { deleted: 2 }, "남의 자료 번호는 무시한다");
  assert.deepEqual(await searchable(e, agentId), []);
  assert.deepEqual(await searchable(e, other), ["남의 본문"]);
  assert.equal(await totalChunks(e), 1);
  assert.equal(e.ctx.storage.files.size, 0);
  const audits = (await e.ctx.system.select().from(core.auditEvents)).filter((a: any) => a.type === "source.delete");
  assert.deepEqual(audits.map((a: any) => a.targetId), [String(file), String(text)]);
});

test("늦게 끝난 작업은 아무것도 쓰지 않는다: 읽는 중에 지우거나 에이전트를 지운 경우", async () => {
  const { e, owner, agentId } = await setup();
  const id = await saveText(e, owner, agentId, "지울 글", "본문");
  e.ctx.ai.embed = async (texts: string[]) => { await e.run(owner, "source_delete", { agentId, sourceIds: [id] }); return texts.map(fakeEmbed); };
  await e.drain();
  assert.equal(await totalChunks(e), 0);
  assert.equal((await e.ctx.system.select().from(core.documents)).length, 0);
  assert.ok((await jobsOf(e, id)).every((j: any) => j.state === "done"));
  // 에이전트를 지운 뒤에 끝난 임베딩도 쓰지 않는다
  const second = await saveText(e, owner, agentId, "둘째", "본문 둘");
  e.ctx.ai.embed = async (texts: string[]) => { await e.run(owner, "agent_delete", { agentId, confirmName: "안내" }); return texts.map(fakeEmbed); };
  await runJobTick(e.ctx.anon, { jobId: (await jobsOf(e, second))[0].id });
  assert.equal(await totalChunks(e), 0);
});

/** 글자 수만 차지하는 자료(색인하지 않는다) */
async function filler(e: Env, agentId: number, chars: number) {
  const [s] = await e.ctx.system.insert(core.sources).values({ agentId, type: "text", title: "채움", status: "ready", enabled: false, charCount: chars }).returning();
  await e.ctx.system.insert(core.documents).values({ agentId, sourceId: s.id, title: "채움", status: "ready", charCount: chars });
}

test("두 문서가 동시에 끝나도 글자 합이 상한을 넘지 않는다(S22). 끈 자료도 센다", async () => {
  const { e, owner, agentId } = await setup();
  await filler(e, agentId, MAX_AGENT_CHARS - 150);
  const a = await saveText(e, owner, agentId, "가", "가".repeat(100)), b = await saveText(e, owner, agentId, "나", "나".repeat(100));
  const jobs = [(await jobsOf(e, a))[0].id, (await jobsOf(e, b))[0].id];
  // 둘 다 임베딩까지 온 뒤에 풀어 준다: 미리 보는 검사는 둘 다 지나고, 색인 트랜잭션이 가른다
  let waiting = 0, open!: () => void;
  const both = new Promise<void>((r) => { open = r; });
  e.ctx.ai.embed = async (texts: string[]) => { if (++waiting === 2) open(); await both; return texts.map(fakeEmbed); };
  await Promise.all(jobs.map((jobId) => runJobTick(e.ctx.anon, { jobId })));
  assert.equal(waiting, 2);
  const results = [await sourceOf(e, a), await sourceOf(e, b)];
  assert.deepEqual(results.map((s) => s.status).sort(), ["failed", "ready"]);
  assert.equal(results.find((s) => s.status === "failed")!.error, "quota");
  const sum = (await e.pg.query<{ n: number }>(`select sum(char_count)::int n from documents where agent_id = ${agentId}`)).rows[0].n;
  assert.ok(sum <= MAX_AGENT_CHARS, String(sum));
  assert.equal(await totalChunks(e), 1);
});

test("관리자가 정한 글자 상한을 만들기, 색인, 목록이 함께 쓴다. 비우면 기본값이다", async () => {
  const { e, owner, agentId } = await setup();
  const limit = async () => (await e.run(owner, "source_list", { agentId })).limits.chars;
  assert.equal(await limit(), MAX_AGENT_CHARS);
  // 팀원은 바꾸지 못한다. 범위를 벗어나면 거절한다
  const mem = await e.member();
  assert.equal(await e.fail(mem, "settings_update", { agentCharLimit: 5_000_000 }), "PERMISSION_DENIED");
  for (const bad of [AGENT_CHAR_LIMIT_MIN - 1, AGENT_CHAR_LIMIT_MAX + 1]) assert.equal(await e.fail(owner, "settings_update", { agentCharLimit: bad }), "VALIDATION_FAILED");

  // 올리면 기본값을 넘어 만들고 색인한다
  await filler(e, agentId, MAX_AGENT_CHARS);
  assert.equal(await e.fail(owner, "source_save_text", { agentId, title: "글", body: "본문" }), "QUOTA_EXCEEDED");
  const got = await e.run(owner, "settings_update", { agentCharLimit: 8_000_000 });
  assert.deepEqual([got.agentCharLimit, got.agentCharDefault, await limit()], [8_000_000, MAX_AGENT_CHARS, 8_000_000]);
  const more = await saveText(e, owner, agentId, "더", "더 넣는 본문");
  await e.drain();
  assert.equal((await sourceOf(e, more)).status, "ready");

  // 내리면 이미 읽은 자료는 그대로 두고 새 자료만 막는다. 색인도 새 값으로 판정한다
  const pending = await saveText(e, owner, agentId, "기다림", "색인 전에 상한이 내려간 본문");
  await e.run(owner, "settings_update", { agentCharLimit: AGENT_CHAR_LIMIT_MIN });
  await e.drain();
  assert.deepEqual([(await sourceOf(e, pending)).status, (await sourceOf(e, pending)).error, (await sourceOf(e, more)).status], ["failed", "quota", "ready"]);
  assert.equal(await e.fail(owner, "source_save_text", { agentId, title: "글", body: "본문" }), "QUOTA_EXCEEDED");

  // 비우면 기본값으로 돌아간다
  const reset = await e.run(owner, "settings_update", { agentCharLimit: null });
  assert.deepEqual([reset.agentCharLimit, await limit()], [null, MAX_AGENT_CHARS]);
});

test("한도(만들 때): 글자 합이 상한 이상이거나 자료 수가 차면 만들 수 없다", async () => {
  const { e, owner, agentId } = await setup();
  await filler(e, agentId, MAX_AGENT_CHARS);
  assert.equal(await e.fail(owner, "source_save_text", { agentId, title: "글", body: "본문" }), "QUOTA_EXCEEDED");
  assert.equal(await uploadFail(e, owner, agentId, "a.txt", "본문"), "QUOTA_EXCEEDED");
  await e.ctx.system.delete(core.sources);
  await e.ctx.system.insert(core.sources).values(Array.from({ length: MAX_AGENT_SOURCES }, (_x, i) => ({ agentId, type: "text", title: `자료 ${i}`, status: "ready" })));
  assert.equal(await e.fail(owner, "source_save_qa", { agentId, title: "큐", questions: ["q"], answer: "a" }), "QUOTA_EXCEEDED");
  assert.equal(await uploadFail(e, owner, agentId, "a.txt", "본문"), "QUOTA_EXCEEDED");
  assert.equal(e.ctx.storage.files.size, 0);
});

const HWPX = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]);

test("HWPX: 서버가 변환을 시작하고(표는 화면에 주지 않는다) octet-stream, shared로 변환해 색인한다. 표가 다르면 쓰지 않는다", async () => {
  const { e, owner, agentId, wf } = await setup();
  const up = await upload(e, owner, agentId, "휴가규정.hwpx", HWPX), id = up.sourceId;
  let d = await docOf(e, id);
  assert.equal(d.status, "converting");
  assert.equal("convert" in up, false, "변환의 표는 화면에 보내지 않는다");
  // 변환은 올리기 액션이 한 번만 시작한다. 작업 실행기는 시작하지 않는다
  await runJobTick(e.ctx.anon, {});
  assert.deepEqual(e.ctx.queue.filter((j) => j.name === "rag.convert").map((j) => j.args), [{ documentId: d.id, token: d.convertToken }]);
  assert.deepEqual(await runConvertDocument(e.ctx.anon, { documentId: d.id, token: "wrong" }, async () => ({ text: "침입 본문" })), { outcome: "stale", chunks: 0 });
  assert.equal(await totalChunks(e), 0);
  await e.drain();
  assert.deepEqual([wf.calls[0].mimeType, wf.calls[0].filename, wf.calls[0].storageId, wf.calls[0].visibility, wf.calls[0].provider], ["application/octet-stream", "휴가규정.hwpx", d.storageKey, "shared", "auto"]);
  d = await docOf(e, id);
  assert.deepEqual([d.status, d.convertToken, (await sourceOf(e, id)).status], ["ready", null, "ready"]);
  assert.deepEqual((await chunksOf(e, id))[0].section_ref.path, ["휴가 규정"]);
  assert.ok((await jobsOf(e, id)).every((j: any) => j.state === "done"), "변환이 끝나면 기다리던 작업이 닫힌다");
});

test("HWPX 실패: 빈 글은 바로 실패, 변환 오류는 한 실행에서 세 번 해 보고 실패, 워크플로의 멈춤 신호는 실패로 세지 않는다", async () => {
  const { e, owner, agentId, wf } = await setup();
  wf.convert = async () => ({ markdown: "", text: "  " });
  const empty = (await upload(e, owner, agentId, "빈변환.hwpx", HWPX)).sourceId;
  await e.drain();
  assert.deepEqual([(await sourceOf(e, empty)).status, (await sourceOf(e, empty)).error, wf.calls.length], ["failed", "convert_empty", 1]);
  wf.convert = async () => { throw Object.assign(new Error("DOCUMENT_PROVIDER_ERROR 내부 메시지"), { code: "DOCUMENT_PROVIDER_ERROR" }); };
  const bad = (await upload(e, owner, agentId, "실패.hwpx", HWPX)).sourceId;
  await e.drain();
  const d = await docOf(e, bad);
  assert.deepEqual([d.status, d.errorCode, wf.runs.length, wf.calls.length], ["failed", "convert_failed", 2, 1 + MAX_DOC_ATTEMPTS]);
  // 멈춤 신호는 그대로 던진다
  const paused = (await upload(e, owner, agentId, "멈춤.hwpx", HWPX)).sourceId;
  await runJobTick(e.ctx.anon, {});
  const p = await docOf(e, paused);
  await assert.rejects(() => runConvertDocument(e.ctx.anon, { documentId: p.id, token: p.convertToken! }, async () => { throw Object.assign(new Error("pause"), { name: "WorkflowV2PauseSignal" }); }), /pause/);
  assert.equal((await docOf(e, paused)).status, "converting");
});

test("HWPX: 10분 안에 돌아오지 않으면 실패이고, 늦게 온 결과는 쓰지 않는다", async () => {
  const { e, owner, agentId } = await setup();
  const id = (await upload(e, owner, agentId, "분실.hwpx", HWPX)).sourceId;
  await runJobTick(e.ctx.anon, {});
  const { convertToken: token, id: documentId } = await docOf(e, id);
  e.ctx.queue.length = 0; // 워크플로 시작이 사라졌다
  e.ctx.state.clock += CONVERT_TIMEOUT_MS - 60_000;
  await sweepIngestJobs(e.ctx.anon); await runJobTick(e.ctx.anon, {});
  assert.equal((await docOf(e, id)).status, "converting", "제한 시간 전에는 기다린다");
  e.ctx.state.clock += 120_000;
  await runJobTick(e.ctx.anon, {});
  assert.deepEqual([(await sourceOf(e, id)).status, (await sourceOf(e, id)).error], ["failed", "convert_timeout"]);
  assert.deepEqual(await runConvertDocument(e.ctx.anon, { documentId, token: token! }, async () => ({ text: "뒤늦은 결과" })), { outcome: "stale", chunks: 0 });
  assert.equal(await totalChunks(e), 0);
  assert.equal((await jobsOf(e, id))[0].state, "done");
});

test("변환하지 못한 문서의 다시 읽기: 파일은 그대로 두고 새 표로 서버가 변환을 다시 시작한다. 이름 바꾸기는 변환을 시작하지 않는다", async () => {
  const { e, owner, agentId, wf } = await setup();
  const good = wf.convert;
  wf.convert = async () => { throw Object.assign(new Error("x"), { code: "DOCUMENT_STORAGE_SCOPE_FORBIDDEN" }); };
  const id = (await upload(e, owner, agentId, "규정.docx", "문서")).sourceId;
  await e.drain();
  const before = await docOf(e, id);
  assert.equal(before.status, "failed");
  await e.run(owner, "source_rename", { agentId, sourceId: id, title: "새 이름" });
  await e.drain();
  assert.deepEqual([(await docOf(e, id)).title, (await docOf(e, id)).status, (await sourceOf(e, id)).status], ["새 이름", "failed", "failed"]);
  wf.convert = good;
  const other = await e.member();
  await e.run(owner, "member_set_role", { userId: other, role: "admin" });
  e.ctx.queue.length = 0;
  const r = await e.run(other, "source_retry", { agentId, sourceId: id });
  const d = await docOf(e, id);
  assert.equal("convert" in r, false, "변환의 표는 화면에 보내지 않는다");
  assert.notEqual(d.convertToken, before.convertToken, "새 표");
  assert.equal(d.storageKey, before.storageKey, "파일은 다시 저장하지 않는다");
  assert.deepEqual([...e.ctx.storage.files.keys()], [d.storageKey]);
  assert.deepEqual(e.ctx.queue.filter((j) => j.name === "rag.convert").map((j) => j.args), [{ documentId: d.id, token: d.convertToken }]);
  assert.equal(await e.fail(other, "source_retry", { agentId, sourceId: id }), "SOURCE_BUSY");
  await e.drain();
  assert.deepEqual([(await sourceOf(e, id)).status, wf.calls.at(-1)!.storageId], ["ready", d.storageKey]);
  // 읽은 글이 있으면 다시 변환하지 않는다
  e.ctx.queue.length = 0;
  await e.run(owner, "source_retry", { agentId, sourceId: id });
  assert.equal(e.ctx.queue.some((j) => j.name === "rag.convert"), false);
});

test("올리기 응답을 잃어 같은 올리기 번호로 다시 올리면 열려 있는 변환을 다시 시작하고, 두 번 돌아도 한 번만 쓴다", async () => {
  const { e, owner, agentId, wf } = await setup();
  const actor = await e.actor(owner);
  const send = () => e.asUser(owner, (c) => uploadFileSource(c, actor, agentId, new File([HWPX], "재시도.hwpx"), "key-lost-reply-1"));
  const first = await send();
  const d = await docOf(e, first.sourceId);
  // 같은 표로는 한 번만 예약된다
  assert.equal((await send()).sourceId, first.sourceId);
  assert.equal(e.ctx.queue.filter((j) => j.name === "rag.convert").length, 1);
  // 시작 자체를 잃었다면 같은 번호의 올리기가 열려 있는 변환을 다시 시작한다
  e.ctx.queue.length = 0;
  e.ctx.seenKeys.clear();
  const again = await send();
  assert.deepEqual([again.sourceId, again.status === "queued" && again.reused], [first.sourceId, true]);
  assert.deepEqual(e.ctx.queue.filter((j) => j.name === "rag.convert").map((j) => j.args), [{ documentId: d.id, token: d.convertToken }]);
  await e.drain();
  assert.equal(wf.calls.length, 1);
});

test("authorizeDocumentRead: 사용자가 없는 rag.convert만 승인한다", async () => {
  const { authorizeDocumentRead } = await import("../gencow/index.ts");
  const call = (actor: { userId: string } | null, name: string) => authorizeDocumentRead({ actor, workflow: { name } });
  assert.deepEqual([call(null, "rag.convert"), call(null, "rag.other"), call({ userId: "u1" }, "rag.convert"), call({ userId: "u1" }, "x")], [true, false, false, false]);
});

test("변환하는 사이에 지운 자료에는 아무것도 쓰지 않는다", async () => {
  const { e, owner, agentId, wf } = await setup();
  const id = (await upload(e, owner, agentId, "지움.hwpx", HWPX)).sourceId;
  wf.convert = async () => { await e.run(owner, "source_delete", { agentId, sourceIds: [id] }); return { text: "변환 결과" }; };
  await e.drain();
  assert.deepEqual(wf.outcomes, ["stale"]);
  assert.equal(await totalChunks(e), 0);
});

test("안전망: 작업이 빠진 자료는 다시 넣고, 작업이 실패로 끝난 자료는 실패로 닫는다", async () => {
  const { e, owner, agentId } = await setup();
  const lost = await saveText(e, owner, agentId, "빠짐", "본문");
  await e.ctx.system.delete(core.ingestJobs);
  e.ctx.queue.length = 0;
  assert.equal((await sweepIngestJobs(e.ctx.anon) as any).queued, 0, "방금 만든 것은 건드리지 않는다");
  e.ctx.state.clock += LEASE_MS + 1_000;
  assert.equal((await sweepIngestJobs(e.ctx.anon) as any).queued, 1);
  await e.drain();
  assert.equal((await sourceOf(e, lost)).status, "ready");
  const dead = await saveText(e, owner, agentId, "죽음", "본문");
  await e.ctx.system.update(core.ingestJobs).set({ state: "failed", finishedAt: new Date(e.ctx.now()) }).where(eq(core.ingestJobs.sourceId, dead));
  e.ctx.state.clock += LEASE_MS + 1_000;
  assert.equal((await sweepIngestJobs(e.ctx.anon) as any).closed, 1);
  assert.deepEqual([(await sourceOf(e, dead)).status, (await sourceOf(e, dead)).error, (await docOf(e, dead)).status], ["failed", "job_failed", "failed"]);
});
