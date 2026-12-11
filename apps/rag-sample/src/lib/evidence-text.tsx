/**
 * 읽은 글(근거 조각, 자료의 글)을 보기 좋게 그린다. 원본은 HWP·DOCX·웹을 변환한 마크다운 비슷한 글이다.
 *  - `<table>…</table>` 표(변환 결과)와 `| 칸 | 칸 |` 줄로 된 마크다운 표 → 표
 *  - `**굵게**` → 굵은 글씨, `<br>` → 줄바꿈
 *  - 나머지는 글 그대로(줄바꿈 유지)
 * HTML을 끼워 넣지 않는다: 표는 DOMParser(스크립트를 실행하지 않는 문서)로 읽어 표 태그와 숫자 칸 속성만 React 요소로 다시 만들고,
 * 그 밖의 태그는 벗기며 script·style 같은 것은 글까지 버린다. 조각이 표 중간에서 잘려도(닫는 태그나 `<table>`이 없어도) 보이는 만큼 그린다.
 */
import { Fragment, createElement, type ReactNode } from "react";

const CELL = "border px-2 py-1 align-top text-left";
const TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption"]);
/** 안의 글도 보이지 않게 버리는 태그 */
const DROP = new Set(["script", "style", "noscript", "template", "iframe", "object", "embed"]);
const span = (el: Element, name: "rowspan" | "colspan") => { const n = Number(el.getAttribute(name)); return Number.isInteger(n) && n > 1 && n <= 100 ? n : undefined; };

/** 한 줄 안: `**굵게**`와 `<br>`. 닫히지 않은 `**`는 글 그대로 둔다 */
const INLINE = /(\*\*[^*\n]+?\*\*|<br\s*\/?>)/gi;
function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (/^<br/i.test(part)) return <br key={i} />;
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return part;
  });
}

function convert(node: Node, key: number): ReactNode {
  if (node.nodeType === 3) return <Fragment key={key}>{inline(node.textContent ?? "")}</Fragment>;
  if (node.nodeType !== 1) return null;
  const el = node as Element, tag = el.tagName.toLowerCase();
  if (DROP.has(tag)) return null;
  const kids = Array.from(el.childNodes).map(convert);
  if (tag === "br") return <br key={key} />;
  if (!TAGS.has(tag)) return <Fragment key={key}>{kids}</Fragment>;
  const props: Record<string, unknown> = { key };
  if (tag === "th" || tag === "td") Object.assign(props, { className: tag === "th" ? `${CELL} bg-muted font-medium` : CELL, rowSpan: span(el, "rowspan"), colSpan: span(el, "colspan") });
  if (tag === "table") props.className = "w-full border-collapse text-xs";
  return createElement(tag, props, kids);
}

const Wrap = ({ children }: { children: ReactNode }) => <div className="my-1 max-w-full overflow-x-auto">{children}</div>;
function HtmlTable({ html }: { html: string }) {
  const table = new DOMParser().parseFromString(html, "text/html").querySelector("table");
  return table ? <Wrap>{convert(table, 0)}</Wrap> : <>{html}</>;
}

/** `| 칸 | 칸 |` 줄들. 구분 줄(`|---|---|`)은 버리고, 첫 줄 바로 뒤에 구분 줄이 있으면 첫 줄을 머리로 본다 */
const SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
function PipeTable({ lines }: { lines: string[] }) {
  const head = lines.length > 1 && SEP.test(lines[1].trim()) ? cells(lines[0]) : null;
  const rows = lines.filter((l, i) => !SEP.test(l.trim()) && !(head && i === 0)).map(cells);
  return (
    <Wrap>
      <table className="w-full border-collapse text-xs">
        {head && <thead><tr>{head.map((c, i) => <th key={i} className={`${CELL} bg-muted font-medium`}>{inline(c)}</th>)}</tr></thead>}
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={CELL}>{inline(c)}</td>)}</tr>)}</tbody>
      </table>
    </Wrap>
  );
}

/** 표가 아닌 글: 연속한 `|` 줄은 마크다운 표, 나머지는 줄바꿈을 지킨 글 */
function Plain({ text }: { text: string }) {
  const out: ReactNode[] = [], buf: string[] = [];
  let table: string[] = [];
  const flushText = () => { const t = buf.join("\n").replace(/^\n+|\n+$/g, ""); buf.length = 0; if (t.trim()) out.push(<span key={out.length} className="block whitespace-pre-wrap">{inline(t)}</span>); };
  const flushTable = () => { if (table.length) out.push(<PipeTable key={out.length} lines={table} />); table = []; };
  for (const line of text.split("\n")) {
    if (line.trim().startsWith("|") && line.trim().length > 1) { flushText(); table.push(line); }
    else { flushTable(); buf.push(line); }
  }
  flushTable(); flushText();
  return <>{out}</>;
}

/** HTML 표 블록의 시작: `<table`, 또는 앞이 잘려 `<tr`로 시작하는 조각 */
const START = /<(table|tr)\b/i;
export function EvidenceText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let rest = text;
  while (rest) {
    const m = START.exec(rest);
    if (!m) { parts.push(<Plain key={parts.length} text={rest} />); break; }
    if (m.index > 0) parts.push(<Plain key={parts.length} text={rest.slice(0, m.index)} />);
    const from = rest.slice(m.index), end = /<\/table>/i.exec(from), block = end ? from.slice(0, end.index + end[0].length) : from;
    parts.push(<HtmlTable key={parts.length} html={m[1].toLowerCase() === "tr" ? `<table>${block}</table>` : block} />);
    rest = end ? from.slice(block.length) : "";
  }
  return <>{parts}</>;
}
