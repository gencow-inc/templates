/**
 * src/lib/md.ts — 답변 글의 표시용 해석. 모델이 쓰는 Markdown 가운데 굵은 글씨, 목록, 제목 줄, `코드`만 알아본다.
 * 만드는 것은 자료 구조뿐이다(HTML 문자열을 만들지 않는다). 화면은 이것을 React 요소로 그리므로 모델이 낸 HTML 태그는 글자로 보이고,
 * 링크(`[글](주소)`)와 그림은 알아보지 않아 글자 그대로 남는다. 근거 번호 `[n]`은 따로 표시한다.
 */
export type Inline = { t: "text" | "bold" | "code"; v: string } | { t: "cite"; no: number };
export type Block = { t: "p"; lines: Inline[][] } | { t: "ul" | "ol"; items: Inline[][] } | { t: "h"; line: Inline[] };

/** 받는 중인 글의 끝에 걸린 반쪽 기호를 숨긴다: 홀로 남은 `*`, 닫히지 않은 `[12`, 닫히지 않은 백틱. 다음 조각이 오면 제 모양으로 나타난다 */
export function trimPartial(text: string): string {
  let out = text.replace(/\[\d*$/, "").replace(/(^|[^*])\*$/, "$1");
  const nl = out.lastIndexOf("\n"), last = out.slice(nl + 1);
  if ((last.match(/`/g) ?? []).length % 2 === 1) { const i = out.lastIndexOf("`"); out = out.slice(0, i) + out.slice(i + 1); } // 마지막 줄에 짝 없는 백틱이 있을 때만 숨긴다
  return out;
}

/**
 * 받는 중인 글과 멈춘 글에서 근거 번호를 뺀다. 번호는 답이 끝나 검증하고 다시 매긴 뒤에야 정해지므로 그 전에는 보여 주지 않는다.
 * 번호가 있던 자리는 비우지 않고 글을 이어 붙인다("처리합니다 [2]. 다음" → "처리합니다. 다음"). 끝에 걸린 반쪽 번호(`[1`, `[1, `)도 뺀다
 */
export function stripCites(text: string): string {
  return text.replace(/[ \t]*\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/g, "").replace(/[ \t]*\[(?:\d[\d,\s]*)?$/, "");
}

export function parseInline(line: string, streaming = false): Inline[] {
  const out: Inline[] = [];
  const push = (v: string) => { if (v) out.push({ t: "text", v }); };
  let rest = line;
  for (;;) {
    const m = /\*\*([^*\n]+?)\*\*|`([^`\n]+)`|\[(\d{1,3})\]/.exec(rest);
    if (!m) break;
    push(rest.slice(0, m.index));
    if (m[1] != null) out.push(...parseInline(m[1], streaming).map((x): Inline => (x.t === "text" ? { t: "bold", v: x.v } : x)));
    else if (m[2] != null) out.push({ t: "code", v: m[2] });
    else out.push({ t: "cite", no: Number(m[3]) });
    rest = rest.slice(m.index + m[0].length);
  }
  // 닫히지 않은 `**`: 받는 중이면 줄 끝까지 굵게 보여 준다(닫는 기호가 오면 그대로 굵은 글씨다. 기호가 보였다 사라지지 않는다). 끝난 글이면 기호만 뺀다
  const open = rest.indexOf("**");
  if (open >= 0) {
    push(rest.slice(0, open));
    const tail = rest.slice(open + 2).replace(/\*\*/g, "");
    if (tail) out.push(streaming ? { t: "bold", v: tail } : { t: "text", v: tail });
  } else push(rest);
  return out;
}

export function parseAnswer(text: string, streaming = false): Block[] {
  const src = (streaming ? trimPartial(text) : text).replace(/\r\n?/g, "\n");
  const blocks: Block[] = [];
  let para: Inline[][] = [];
  const flush = () => { if (para.length) blocks.push({ t: "p", lines: para }); para = []; };
  for (const raw of src.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line), ul = /^\s*[-*•]\s+(.*)$/.exec(line), ol = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ t: "h", line: parseInline(h[1].replace(/\s+#+\s*$/, ""), streaming) }); continue; }
    if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol", item = parseInline((ul ?? ol)![1], streaming), last = blocks.at(-1);
      if (last && last.t === kind) last.items.push(item); else blocks.push({ t: kind, items: [item] });
      continue;
    }
    para.push(parseInline(line.trimStart(), streaming));
  }
  flush();
  return blocks;
}
