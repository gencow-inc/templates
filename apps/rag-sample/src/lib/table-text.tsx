/**
 * 읽은 글 속의 표(`<table>…</table>`, HWP·DOCX 변환 결과)를 표로 그린다. 나머지는 글 그대로다.
 * HTML을 끼워 넣지 않는다: DOMParser(스크립트를 실행하지 않는 문서)로 읽고, 표 태그와 숫자 칸 속성만 React 요소로 다시 만든다.
 * 조각이 표 중간에서 잘렸어도(닫는 태그나 `<table>`이 없어도) 보이는 만큼 그린다.
 */
import { Fragment, createElement, type ReactNode } from "react";

const CELL = "border px-2 py-1 align-top text-left";
/** 안의 글도 보이지 않게 버리는 태그 */
const DROP = new Set(["script", "style", "noscript", "template", "iframe", "object", "embed"]);
const TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption"]);
const span = (el: Element, name: "rowspan" | "colspan") => { const n = Number(el.getAttribute(name)); return Number.isInteger(n) && n > 1 && n <= 100 ? n : undefined; };

function convert(node: Node, key: number): ReactNode {
  if (node.nodeType === 3) return node.textContent;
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

function Table({ html }: { html: string }) {
  const doc = new DOMParser().parseFromString(html, "text/html"), table = doc.querySelector("table");
  if (!table) return <>{html}</>;
  return <div className="my-1 max-w-full overflow-x-auto">{convert(table, 0)}</div>;
}

/** 표 블록의 시작: `<table`, 또는 앞이 잘려 `<tr`로 시작하는 조각 */
const START = /<(table|tr)\b/i;
export function TableText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let rest = text, i = 0;
  while (rest) {
    const m = START.exec(rest);
    if (!m) { parts.push(rest); break; }
    if (m.index > 0) parts.push(rest.slice(0, m.index).replace(/\n+$/, ""));
    const from = rest.slice(m.index), end = /<\/table>/i.exec(from), block = end ? from.slice(0, end.index + end[0].length) : from;
    parts.push(<Table key={i++} html={m[1].toLowerCase() === "tr" ? `<table>${block}</table>` : block} />);
    rest = end ? from.slice(block.length).replace(/^\n+/, "") : "";
  }
  return <>{parts.map((p, j) => (typeof p === "string" ? <span key={j} className="block whitespace-pre-wrap">{p}</span> : <Fragment key={j}>{p}</Fragment>))}</>;
}
