/**
 * 읽은 글(근거 조각, 자료의 글)을 마크다운으로 그린다. 원본은 HWP·DOCX·웹을 변환한 마크다운과 HTML 표(`<table>`, `<br>`)가 섞인 글이다.
 * 마크다운은 GFM(표, 목록, 제목, 굵게, 링크, 코드, 취소선)까지 그린다.
 * 안전: 글 속의 HTML은 rehype-raw로 읽은 뒤 rehype-sanitize가 허용한 태그만 남긴다. script·style은 글까지 버리고 이미지는 쓰지 않으며,
 * 링크는 http(s)·mailto만 열린다. 조각이 표 중간에서 잘려도(닫는 태그나 `<table>`이 없어도) 보이는 만큼 그린다.
 */
import { useMemo, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema, type Options as Schema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const schema: Schema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== "img"),
  strip: [...(defaultSchema.strip ?? []), "script", "style"],
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "mailto"] },
};

const CELL = "border px-2 py-1 align-top text-left";
const HEAD = "mt-3 font-semibold first:mt-0";
const components: Components = {
  // 한 줄 바꿈도 줄로 보인다(변환한 글은 줄바꿈으로 나눈 것이 많다)
  p: ({ children }) => <p className="whitespace-pre-line">{children}</p>,
  h1: ({ children }) => <p className={`${HEAD} text-base`}>{children}</p>,
  h2: ({ children }) => <p className={`${HEAD} text-base`}>{children}</p>,
  h3: ({ children }) => <p className={HEAD}>{children}</p>,
  h4: ({ children }) => <p className={HEAD}>{children}</p>,
  h5: ({ children }) => <p className={HEAD}>{children}</p>,
  h6: ({ children }) => <p className={HEAD}>{children}</p>,
  ul: ({ children }) => <ul className="list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li className="whitespace-pre-line">{children}</li>,
  blockquote: ({ children }) => <blockquote className="border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-2" />,
  pre: ({ children }) => <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-[0.92em]">{children}</pre>,
  code: ({ children, className }) => <code className={className ?? "rounded-sm bg-muted px-1 font-mono text-[0.92em]"}>{children}</code>,
  a: ({ href, children }) => (href && /^(https?:|mailto:)/i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline underline-offset-2">{children}</a>
    : <span>{children}</span>),
  table: ({ children }) => <div className="max-w-full overflow-x-auto"><table className="w-full border-collapse text-xs [&>thead:not(:has(th:not(:empty)))]:hidden">{children}</table></div>,
  th: ({ children, colSpan, rowSpan }) => <th colSpan={colSpan} rowSpan={rowSpan} className={`${CELL} bg-muted font-medium`}>{children}</th>,
  td: ({ children, colSpan, rowSpan }) => <td colSpan={colSpan} rowSpan={rowSpan} className={CELL}>{children}</td>,
};

/** `| 칸 | 칸 |` 줄. 구분 줄은 `|---|---|` */
const isRow = (l: string) => l.trim().length > 1 && l.trim().startsWith("|");
const isSep = (l: string) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(l.trim());
const cellCount = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").length;
/** 머리 줄이 없는 `|` 표(조각이 표 중간에서 시작한 경우)에는 보이지 않는 빈 머리 줄을 붙여 표로 읽히게 한다 */
function withHeaders(text: string): string {
  const lines = text.split("\n"), out: string[] = [];
  for (let i = 0; i < lines.length;) {
    if (!isRow(lines[i])) { out.push(lines[i++]); continue; }
    let j = i;
    while (j < lines.length && isRow(lines[j])) j++;
    let block = lines.slice(i, j);
    i = j;
    if (block.length > 1 && isSep(block[1])) { out.push("", ...block, ""); continue; }
    if (isSep(block[0])) block = block.slice(1);
    if (!block.length) continue;
    const n = Math.max(...block.map(cellCount));
    out.push("", `|${" |".repeat(n)}`, `|${"---|".repeat(n)}`, ...block, "");
  }
  return out.join("\n");
}

/** 마크다운이 HTML 표를 한 덩어리로 읽도록 다듬는다: 표 앞뒤는 빈 줄, 표 안의 빈 줄은 없앤다, 앞이 잘려 `<tr`로 시작하면 `<table>`을 붙인다 */
export function prepare(text: string): string {
  const first = /<(table|tr)\b/i.exec(text);
  let t = first && first[1].toLowerCase() === "tr" ? `${text.slice(0, first.index)}<table>${text.slice(first.index)}` : text;
  t = t.replace(/<table\b[\s\S]*?(?:<\/table>|$)/gi, (block) => `\n\n${block.replace(/\n[ \t]*(?:\n[ \t]*)+/g, "\n")}\n\n`);
  return withHeaders(t);
}

export function EvidenceText({ text }: { text: string }): ReactNode {
  const source = useMemo(() => prepare(text), [text]);
  return (
    <div className="flex min-w-0 flex-col gap-2 break-words">
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]} components={components}>{source}</Markdown>
    </div>
  );
}
