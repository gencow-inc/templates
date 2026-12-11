/** D: 조각내기와 앱 안의 글자 뽑기 */
import test from "node:test";
import assert from "node:assert/strict";
import { CHUNK_MAX_TOKENS, MAX_FILE_BYTES } from "../gencow/constants.ts";
import { chunkQa, chunkText, estimateTokens, qaContent } from "../gencow/lib/chunk.ts";
import { conversionFailure, extractText, fromConversion } from "../gencow/lib/extract.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

test("제목은 섹션 경계이고, 긴 문단은 상한 안의 조각으로 나뉜다", () => {
  const long = Array.from({ length: 80 }, (_x, i) => `${i}번째 문장은 환불 절차를 설명한다.`).join(" ");
  const parts = chunkText(`머리말이다.\n\n# 환불\n\n## 기간\n\n7일 안에 신청한다.\n\n# 배송\n\n${long}`);
  assert.deepEqual(parts.slice(0, 2).map((c) => [c.sectionRef.path, c.text]), [[[], "머리말이다."], [["환불", "기간"], "7일 안에 신청한다."]]);
  assert.ok(parts.length > 3);
  for (const c of parts) assert.ok(estimateTokens(c.text) <= CHUNK_MAX_TOKENS + 2, `${estimateTokens(c.text)}`);
  assert.deepEqual(parts.map((c) => c.ordinal), parts.map((_c, i) => i));
  assert.deepEqual(chunkText("# 제목만"), []);
  // 나뉜 표는 머리 줄을 되풀이한다
  const table = ["품목 | 값", ...Array.from({ length: 150 }, (_x, i) => `품목 번호 ${i} | ${i * 1000}원`)].join("\n");
  const rows = chunkText(table);
  assert.ok(rows.length > 1 && rows.every((c) => c.text.startsWith("품목 | 값\n")));
});

test("긴 표도 모든 줄을 담는다. 머리 줄이 길면 되풀이하지 않아 조각이 줄 수만큼 늘지 않는다", () => {
  const body = Array.from({ length: 1_000 }, (_x, i) => `품목${i}번 | ${i * 10}원`);
  const all = chunkText(["품목 | 값", ...body].join("\n")).map((c) => c.text).join("\n").split("\n");
  assert.deepEqual(body.filter((line) => !all.includes(line)), []);
  const header = `${"아주 긴 머리 칸 ".repeat(45)}| 값`;
  assert.ok(estimateTokens(header) > CHUNK_MAX_TOKENS / 4);
  const parts = chunkText([header, ...body].join("\n")), text = parts.map((c) => c.text).join("\n");
  assert.equal(text.split(header).length - 1, 1, "머리 줄은 한 번만");
  assert.ok(body.every((line) => text.includes(line)));
  assert.ok(parts.length < 60, `${parts.length}`);
  for (const c of parts) assert.ok(estimateTokens(c.text) <= CHUNK_MAX_TOKENS + 2);
});

test("추출: 글자 상한에서 잘린 것을 알린다. 글자당 4바이트인 글도 놓치지 않는다", async () => {
  const cut = async (s: string) => { const r = await extractText("a.txt", bytes(s), { maxChars: 100 }); assert.equal(r.status, "ok"); return r.status === "ok" && r.truncated; };
  assert.equal(await cut("가".repeat(100)), false);
  assert.equal(await cut("가".repeat(101)), true);
  // 바이트 상한(maxChars*3+4)에서 잘려도 글자 수가 상한을 넘지 않는 경우
  assert.equal(await cut("\u{1F600}".repeat(100)), true);
});

test("Q&A 하나는 조각 하나다. 질문이 모두 앞에 오고 답은 그대로다", () => {
  const questions = ["환불은 어떻게 하나요?", "돈을 돌려받고 싶어요"], answer = "# 환불\n\n7일 안에 신청하세요.";
  const [c, ...rest] = chunkQa(questions, answer);
  assert.equal(rest.length, 0);
  assert.equal(c.text, qaContent(questions, answer));
  assert.ok(c.text.startsWith(questions.join("\n")));
  assert.deepEqual(c.sectionRef, { path: [], start: 0, end: c.text.length });
});

test("상한을 넘는 Q&A는 답을 나누고 조각마다 질문을 앞에 둔다", () => {
  const questions = ["환불은 어떻게 하나요?", "환불 기간은?"];
  const answer = Array.from({ length: 120 }, (_x, i) => `단계 ${i}: 담당자에게 신청서를 보낸다.`).join("\n\n");
  const parts = chunkQa(questions, answer);
  assert.ok(parts.length > 1);
  for (const c of parts) {
    assert.ok(c.text.startsWith(questions.join("\n") + "\n\n"));
    assert.ok(estimateTokens(c.text) <= CHUNK_MAX_TOKENS * 1.1, `${estimateTokens(c.text)}`); // 문단 사이의 빈 줄은 추정에 들지 않아 조금 넘을 수 있다
  }
  const all = parts.map((c) => c.text).join("\n");
  for (const i of [0, 60, 119]) assert.ok(all.includes(`단계 ${i}:`));
  // 질문만으로 상한을 넘어도 조각은 상한 안이다(들어가는 질문까지만 앞에 둔다)
  const many = Array.from({ length: 50 }, (_x, i) => `질문 ${i} ${"가".repeat(200)}`);
  const big = chunkQa(many, "짧은 답");
  assert.ok(big.every((c) => c.text.startsWith("질문 0 ") && c.text.endsWith("짧은 답") && estimateTokens(c.text) <= CHUNK_MAX_TOKENS + 4));
  // 첫 질문 하나가 예산보다 길면 잘라서 담는다
  const huge = chunkQa(["가".repeat(1_000)], "답");
  assert.ok(huge[0].text.startsWith("가가가") && estimateTokens(huge[0].text) <= CHUNK_MAX_TOKENS + 4);
});

test("추출: 받지 않는 형식, 크기 초과, 빈 파일. 문서는 모두 플랫폼 변환으로 보낸다", async () => {
  for (const name of ["a.html", "a.htm", "a.doc", "a.png", "a.zip", "이름"]) assert.deepEqual(await extractText(name, bytes("x")), { status: "skipped", reason: "unsupported" }, name);
  assert.deepEqual(await extractText("a.txt", new Uint8Array(MAX_FILE_BYTES + 1)), { status: "skipped", reason: "too_large" });
  assert.deepEqual(await extractText("a.txt", new Uint8Array(0)), { status: "skipped", reason: "empty" });
  assert.deepEqual(await extractText("a.txt", bytes(" \n ")), { status: "skipped", reason: "empty" });
  for (const name of ["a.pdf", "a.docx", "a.XLSX", "a.pptx", "a.hwpx", "a.hwp", "공문.HWP"]) assert.deepEqual(await extractText(name, bytes("PK")), { status: "convert" }, name);
});

test("추출: 글 파일은 앱이 읽는다. CP949도 읽고 BOM과 널 문자는 지운다", async () => {
  const text = async (name: string, b: Uint8Array) => { const r = await extractText(name, b); assert.equal(r.status, "ok", name); return r.status === "ok" ? r.text : ""; };
  assert.equal(await text("a.md", bytes("\ufeff# 제목\r\n본문\u0000")), "# 제목\n본문");
  assert.equal(await text("a.csv", bytes("이름,부서\n도윤,재무")), "이름,부서\n도윤,재무");
  assert.equal(await text("cp949.txt", new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb])), "한글");
});

test("변환 결과: markdown을 쓰고, 그림 표시를 지우고, 변환기가 뺀 수를 센다", () => {
  assert.deepEqual(
    fromConversion("docx", { markdown: "![image](image_001.png)\n\n## 요금\n\n\n\n| 구역 | 값 |", text: "구조 없는 글", warnings: ["[SKIPPED_IMAGE] 그림 1개"] }),
    { status: "ok", text: "## 요금\n\n| 구역 | 값 |", removed: 0 });
  assert.deepEqual(fromConversion("pdf", { markdown: "본문 ".repeat(20), warnings: ["[HIDDEN_TEXT_FILTERED] 144개 머리글/바닥글 요소 제거됨"] }), { status: "ok", text: "본문 ".repeat(20).trim(), removed: 144 });
  assert.deepEqual(fromConversion("docx", { markdown: "", text: "글만" }), { status: "ok", text: "글만", removed: 0 });
  assert.deepEqual(fromConversion("xlsx", { markdown: " \n " }), { status: "failed", reason: "convert_empty" });
});

test("변환 결과: 글자 층이 없는 PDF는 오류 없이 쪽 표시만 와도 읽지 못한 것으로 한다", () => {
  const local = { provider: "local_text" };
  assert.deepEqual(fromConversion("pdf", { markdown: "-- 1 of 3 --\n\n-- 2 of 3 --\n\n-- 3 of 3 --", providerTrace: local }), { status: "failed", reason: "unreadable_pdf" });
  // 쪽 수에 비해 글이 적다
  assert.deepEqual(fromConversion("pdf", { markdown: "표지 한 줄만 글자다\n\n-- 1 of 3 --\n\n-- 2 of 3 --\n\n-- 3 of 3 --", providerTrace: local }), { status: "failed", reason: "unreadable_pdf" });
  const ok = fromConversion("pdf", { markdown: `${"환불은 7일 안에 신청합니다. ".repeat(4)}\n\n-- 1 of 1 --`, providerTrace: local });
  assert.ok(ok.status === "ok" && !ok.text.includes("of 1"));
  assert.deepEqual(fromConversion("pdf", { markdown: "" }), { status: "failed", reason: "unreadable_pdf" });
});

test("변환 실패: 다시 해도 같은 것은 이유를 정하고, 일시 오류는 다시 해 보게 둔다", () => {
  const err = (code: string, message = "") => Object.assign(new Error(message), { code });
  assert.deepEqual([
    conversionFailure("docx", err("DOCUMENT_PROVIDER_ERROR", 'kordoc convert server returned 415: {"error":{"code":"UNSUPPORTED_FORMAT"}}')),
    conversionFailure("pdf", err("DOCUMENT_PAID_FALLBACK_REQUIRED")), conversionFailure("pdf", err("DOCUMENT_PROVIDER_EMPTY_OUTPUT")),
    conversionFailure("pptx", err("DOCUMENT_EXTERNAL_PROVIDER_REQUIRED")), conversionFailure("docx", err("DOCUMENT_TOO_LARGE")), conversionFailure("docx", err("DOCUMENT_UNSUPPORTED_TYPE")),
  ], ["corrupt", "unreadable_pdf", "unreadable_pdf", "convert_empty", "too_large", "unsupported"]);
  for (const code of ["DOCUMENT_PROVIDER_ERROR", "DOCUMENT_PROVIDER_TIMEOUT", "DOCUMENT_CONVERT_UNAVAILABLE", ""]) assert.equal(conversionFailure("docx", err(code, "일시 오류")), null, code);
});

const htmlTable = (rows: number, cell = "내용") => `<table>\n<tr><th>구분</th><th>${cell}</th></tr>\n${Array.from({ length: rows }, (_x, i) => `<tr><td>항목 ${i}</td><td>${i * 100}원 ${cell}을 설명하는 칸입니다</td></tr>`).join("\n")}\n</table>`;

test("표는 상한의 2배까지는 한 조각으로 두고, 파이프 표도 같다", () => {
  // 상한을 넘지만 2배 안인 표
  let n = 5, html = htmlTable(n);
  while (estimateTokens(html) <= CHUNK_MAX_TOKENS * 1.2) html = htmlTable(++n);
  assert.ok(estimateTokens(html) <= CHUNK_MAX_TOKENS * 2);
  const parts = chunkText(`앞 설명이다.\n\n${html}\n\n뒤 설명이다.`);
  assert.deepEqual(parts.map((c) => c.text.startsWith("<table>")), [false, true, false], "표 하나가 한 조각");
  assert.equal(parts[1].text, html);
  const pipe = ["품목 | 값", ...Array.from({ length: 70 }, (_x, i) => `품목 번호 ${i} | ${i * 1000}원`)].join("\n");
  assert.ok(estimateTokens(pipe) > CHUNK_MAX_TOKENS && estimateTokens(pipe) <= CHUNK_MAX_TOKENS * 2, `${estimateTokens(pipe)}`);
  assert.equal(chunkText(pipe).length, 1);
});

test("HTML 표: 안의 빈 줄과 # 줄은 표 안이고, 큰 표는 행 단위로 나누며 머리 행을 되풀이한다", () => {
  const withBlank = `<table>\n<tr><td>가</td>\n\n<td># 번호가 아니다</td></tr>\n</table>\n\n다음 글`;
  const small = chunkText(withBlank);
  assert.equal(small.length, 1, "작은 표와 뒤의 글은 한 조각");
  assert.ok(small[0].text.startsWith("<table>\n<tr><td>가</td>\n\n<td># 번호가 아니다</td></tr>\n</table>"), "표 안의 빈 줄이 표를 끊지 않는다");
  assert.deepEqual(small[0].sectionRef.path, [], "표 안의 #은 제목이 아니다");
  const big = htmlTable(300);
  assert.ok(estimateTokens(big) > CHUNK_MAX_TOKENS * 2);
  const parts = chunkText(big);
  assert.ok(parts.length > 2);
  for (const c of parts) {
    assert.ok(c.text.startsWith("<table>\n<tr><th>구분</th>") && c.text.endsWith("</table>"), "조각마다 머리 행과 table");
    assert.equal((c.text.match(/<tr/g) ?? []).length, (c.text.match(/<\/tr>/g) ?? []).length, "행이 중간에서 잘리지 않는다");
    assert.ok(estimateTokens(c.text) <= CHUNK_MAX_TOKENS + 2, `${estimateTokens(c.text)}`);
  }
  const text = parts.map((c) => c.text).join("\n");
  for (let i = 0; i < 300; i++) assert.ok(text.includes(`<td>항목 ${i}</td>`), `행 ${i}`);
  // 닫는 태그가 없는 표(글이 잘린 경우)도 표로 담는다
  assert.equal(chunkText("<table>\n<tr><td>가</td><td>나</td></tr>\n<tr><td>다").length, 1);
});
