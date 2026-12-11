/**
 * gencow/lib/chunk.ts — 추출한 글을 조각으로 나눈다. 순수 함수다.
 *  - 제목(`#`~`######`)을 섹션 경계로 삼고, 조각이 섹션을 넘지 않게 한다. 조각마다 섹션 제목 경로와 문서 안의 글자 범위를 남긴다(인용이 이 위치를 가리킨다).
 *  - 조각 상한은 CHUNK_MAX_TOKENS(추정값), 겹침은 없다. 문단을 쪼개지 않고 담되, 상한보다 긴 문단은 문장·줄 단위로 나눈다.
 *  - 표는 한 덩어리로 본다: 연속한 ` | ` 줄, 그리고 `<table>…</table>`(HWP·DOCX 변환 결과. 안의 빈 줄과 `#`로 시작하는 줄도 표 안이다).
 *    상한의 `CHUNK_TABLE_FACTOR`배까지는 쪼개지 않고 한 조각으로 둔다. 그보다 크면 줄(HTML은 `<tr>`) 단위로 나누고 첫 줄(머리)을 조각마다 되풀이한다.
 *  - 표(연속한 ` | ` 줄)는 모든 줄을 담는다(분량은 문서의 글자 상한이 막는다). 표가 여러 조각으로 나뉘면 첫 줄(머리 줄)을 조각마다 되풀이한다.
 *    머리 줄이 조각 상한의 1/4을 넘으면 되풀이하지 않는다(조각이 줄 수만큼 늘어 임베딩이 몇 배가 된다).
 *  - 조각 본문에는 문서 제목을 붙이지 않는다. 임베딩을 만들 때만 `embedInput`으로 제목과 섹션 경로를 앞에 붙인다.
 */
import { CHUNK_MAX_TOKENS, CHUNK_TABLE_FACTOR } from "../constants";

export type SectionRef = { path: string[]; start: number; end: number };
export type Chunk = { ordinal: number; sectionRef: SectionRef; text: string };

/** 토큰 수 추정(지식 검색의 실측에 맞춘 값): 한글·한자·가나는 글자당 1.05, 그 밖은 4글자에 1 */
export function estimateTokens(s: string): number {
  let cjk = 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3130 && c <= 0x318f)) cjk++; }
  return Math.ceil(cjk * 1.05 + (s.length - cjk) / 4);
}

type Block = { text: string; start: number; end: number; table?: boolean; html?: boolean };
const isTableLine = (l: string) => / \| /.test(l) || /^\|.*\|$/.test(l.trim());
const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;

/** 긴 글을 상한 안의 조각들로 자른다: 줄 → 문장 → 글자 수 순서 */
function splitLong(text: string, start: number, max: number): Block[] {
  const out: Block[] = [];
  const pieces: { t: string; s: number }[] = [];
  const re = /[^\n.!?。？！]+[.!?。？！]*\s*|[.!?。？！]+\s*|\n+/g;
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) pieces.push({ t: m[0], s: m.index });
  let cur = "", curStart = 0;
  const flush = () => { if (cur.trim()) out.push({ text: cur.trim(), start: start + curStart, end: start + curStart + cur.length }); cur = ""; };
  for (const p of pieces) {
    if (estimateTokens(p.t) > max) { // 문장 하나가 상한보다 길다: 글자 수로 자른다
      flush();
      const step = Math.max(Math.floor(p.t.length * max / estimateTokens(p.t)), 50);
      for (let i = 0; i < p.t.length; i += step) { const seg = p.t.slice(i, i + step); if (seg.trim()) out.push({ text: seg.trim(), start: start + p.s + i, end: start + p.s + i + seg.length }); }
      continue;
    }
    if (cur && estimateTokens(cur + p.t) > max) flush();
    if (!cur) curStart = p.s;
    cur += p.t;
  }
  flush();
  return out;
}

export function chunkText(text: string, opts: { maxTokens?: number } = {}): Chunk[] {
  const max = opts.maxTokens ?? CHUNK_MAX_TOKENS;
  const chunks: Chunk[] = [];
  const path: string[] = [];
  let pending: Block[] = [], pendingPath: string[] = [];
  const emit = (blocks: Block[], p: string[]) => {
    if (!blocks.length) return;
    const body = blocks.map((b) => b.text).join("\n\n");
    chunks.push({ ordinal: chunks.length, sectionRef: { path: [...p], start: blocks[0].start, end: blocks[blocks.length - 1].end }, text: body });
  };
  const flush = () => { emit(pending, pendingPath); pending = []; };
  const add = (b: Block) => {
    const size = estimateTokens(b.text);
    if (b.table && size > max && size <= max * CHUNK_TABLE_FACTOR) { flush(); emit([b], path); return; } // 표는 조금 크더라도 한 조각으로
    if (size > max) {
      flush();
      if (b.html) { // HTML 표: `<tr>` 단위로 채우고 머리 행을 되풀이한다. 조각마다 `<table>`로 감싼다
        const trs: string[] = b.text.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
        if (trs.length < 2) { for (const part of splitLong(b.text, b.start, max)) emit([part], path); return; }
        const head = estimateTokens(trs[0] ?? "") <= max / 4 ? trs.slice(0, 1) : [];
        const wrap = (rs: string[]) => `<table>\n${rs.join("\n")}\n</table>`;
        let cur: string[] = [...head];
        const out = () => { if (cur.length > head.length) emit([{ text: wrap(cur), start: b.start, end: b.end }], path); cur = [...head]; };
        for (const r of trs.slice(head.length)) {
          if (estimateTokens(r) > max) { out(); for (const part of splitLong(r, b.start, max)) emit([part], path); continue; } // 한 행이 상한보다 길다
          if (cur.length > head.length && estimateTokens(wrap([...cur, r])) > max) out();
          cur.push(r);
        }
        out();
      } else if (b.table) { // 표: 줄 단위로 채우고 머리 줄을 되풀이한다
        const lines = b.text.split("\n");
        const head = lines.length > 1 && estimateTokens(lines[0]) <= max / 4 ? [lines[0]] : [];
        let cur: string[] = [...head];
        const out = () => { if (cur.length > head.length) emit([{ text: cur.join("\n"), start: b.start, end: b.end }], path); cur = [...head]; };
        for (const l of lines.slice(head.length)) {
          if (estimateTokens(l) > max) { out(); for (const part of splitLong(l, b.start, max)) emit([part], path); continue; } // 한 줄이 상한보다 긴 표
          if (cur.length > head.length && estimateTokens([...cur, l].join("\n")) > max) out();
          cur.push(l);
        }
        out();
      } else for (const part of splitLong(b.text, b.start, max)) emit([part], path);
      return;
    }
    const total = pending.reduce((n, x) => n + estimateTokens(x.text), 0);
    if (pending.length && total + size > max) flush();
    if (!pending.length) pendingPath = [...path];
    pending.push(b);
  };

  // 줄을 읽으며 문단, 표, 제목으로 묶는다
  const lines = text.split("\n");
  let pos = 0, para: string[] = [], paraStart = 0, table = false;
  const closePara = (endPos: number) => {
    if (!para.length) return;
    const t = para.join("\n").trim();
    if (t) add({ text: t, start: paraStart, end: endPos, table });
    para = []; table = false;
  };
  const opens = (l: string) => (l.match(/<table\b/gi) ?? []).length - (l.match(/<\/table>/gi) ?? []).length;
  let html: { lines: string[]; start: number; depth: number } | null = null;
  const closeHtml = (endPos: number) => { if (html) add({ text: html.lines.join("\n").trim(), start: html.start, end: endPos, table: true, html: true }); html = null; };
  for (const line of lines) {
    const lineStart = pos; pos += line.length + 1;
    if (html) { html.lines.push(line); html.depth += opens(line); if (html.depth <= 0) closeHtml(pos - 1); continue; } // 표 안은 빈 줄과 `#` 줄도 그대로 담는다
    if (/<table\b/i.test(line)) {
      closePara(lineStart);
      html = { lines: [line], start: lineStart, depth: opens(line) };
      if (html.depth <= 0) closeHtml(pos - 1);
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      closePara(lineStart); flush();
      const depth = h[1].length;
      path.length = Math.min(path.length, depth - 1);
      while (path.length < depth - 1) path.push("");
      path[depth - 1] = h[2].trim().slice(0, 120);
      continue;
    }
    if (!line.trim()) { closePara(lineStart); continue; }
    const tl = isTableLine(line);
    if (para.length && tl !== table) closePara(lineStart);
    if (!para.length) { paraStart = lineStart; table = tl; }
    para.push(line);
  }
  closeHtml(text.length); closePara(text.length); flush();
  return chunks.map((c, i) => ({ ...c, ordinal: i, sectionRef: { ...c.sectionRef, path: c.sectionRef.path.filter(Boolean) } }));
}

// ── Q&A  ──────────────────────────────────
/** Q&A의 읽은 글: 질문 모두(한 줄에 하나) + 빈 줄 + 답 */
export const qaContent = (questions: string[], answer: string) => `${questions.join("\n")}\n\n${answer}`;

/** 토큰 상한 안으로 앞부분을 자른다 */
function headWithin(s: string, max: number): string {
  let out = s;
  while (out && estimateTokens(out) > max) out = out.slice(0, Math.floor(out.length * Math.min(max / estimateTokens(out), 0.95)));
  return out;
}
/** 나눈 조각 앞에 둘 질문. 질문만으로 상한의 절반을 넘으면 들어가는 데까지만 담는다(첫 질문은 잘라서라도 담는다) */
function questionPrefix(questions: string[], budget: number): string {
  const kept: string[] = [];
  for (const q of questions) {
    if (estimateTokens([...kept, q].join("\n")) > budget) break;
    kept.push(q);
  }
  return kept.length ? kept.join("\n") : headWithin(questions[0] ?? "", budget);
}

/**
 * Q&A 하나는 조각 하나(질문 모두 + 답)다. 상한을 넘으면 답을 나누고 조각마다 질문을 앞에 둔다.
 * 조각 본문이 질문으로 시작하므로 임베딩 입력도 이 본문을 그대로 쓴다. 글자 범위는 `qaContent` 안의 위치다.
 */
export function chunkQa(questions: string[], answer: string, opts: { maxTokens?: number } = {}): Chunk[] {
  const max = opts.maxTokens ?? CHUNK_MAX_TOKENS, full = qaContent(questions, answer);
  const whole: Chunk[] = [{ ordinal: 0, sectionRef: { path: [], start: 0, end: full.length }, text: full }];
  if (estimateTokens(full) <= max) return whole;
  const prefix = questionPrefix(questions, Math.floor(max / 2)), offset = full.length - answer.length;
  const parts = chunkText(answer, { maxTokens: Math.max(max - estimateTokens(prefix), 1) });
  if (!parts.length) return whole;
  return parts.map((c, i) => ({ ordinal: i, sectionRef: { path: c.sectionRef.path, start: offset + c.sectionRef.start, end: offset + c.sectionRef.end }, text: `${prefix}\n\n${c.text}` }));
}

/** 임베딩에 넣는 글: 문서 제목과 섹션 경로를 조각 앞에 붙인다. 저장하는 조각 본문에는 붙이지 않는다 */
export const embedInput = (title: string, c: Pick<Chunk, "sectionRef" | "text">) => [title, ...c.sectionRef.path].filter(Boolean).join(" > ") + "\n" + c.text;
