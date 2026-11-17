import DOMPurify from "dompurify";
import { marked } from "marked";

/** 마크다운 → 안전한 HTML. 원시 HTML과 스크립트는 제거한다(XSS 방지). */
export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { async: false, gfm: true }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input"] });
}
