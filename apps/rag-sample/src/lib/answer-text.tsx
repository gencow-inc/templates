/** 답변 글을 그린다(굵은 글씨, 목록, 제목 줄, 코드, 근거 번호). 해석은 lib/md.ts가 하고 여기서는 React 요소만 만든다. HTML을 끼워 넣지 않는다 */
import type { ReactNode } from "react";
import { parseAnswer, stripCites, type Inline } from "./md";

/** `cite`를 주지 않으면 근거 번호를 보여 주지 않는다(받는 중인 글, 멈춘 글) */
export function AnswerText({ text, streaming, cite }: { text: string; streaming?: boolean; cite?: (no: number, key: number) => ReactNode }) {
  const inline = (list: Inline[]) => list.map((x, i) => (x.t === "cite" ? (cite ? cite(x.no, i) : null) : x.t === "bold" ? <strong key={i}>{x.v}</strong> : x.t === "code" ? <code key={i} className="rounded-sm bg-muted px-1 font-mono text-[0.92em]">{x.v}</code> : <span key={i}>{x.v}</span>));
  return (
    <>
      {parseAnswer(cite ? text : stripCites(text), streaming).map((b, i) =>
        b.t === "p" ? <p key={i}>{b.lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l)}</span>)}</p>
        : b.t === "h" ? <p key={i} className="font-semibold">{inline(b.line)}</p>
        : b.t === "ul" ? <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>
        : <ol key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>)}
    </>
  );
}
