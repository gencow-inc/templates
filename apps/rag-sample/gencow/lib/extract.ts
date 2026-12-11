/**
 * gencow/lib/extract.ts — 파일에서 글자를 얻는다.
 *  - 글 파일(TXT, Markdown, CSV)은 앱이 직접 읽는다. UTF-8이 아니면 CP949로 읽는다.
 *  - 문서(PDF, DOCX, XLSX, PPTX, HWPX, HWP)는 플랫폼의 문서 변환(워크플로 안에서만 호출)으로 보낸다 → `status: "convert"`.
 *    변환 결과를 색인할 글로 바꾸는 일(`fromConversion`)과 실패의 갈래(`conversionFailure`)도 여기에 둔다.
 *  - 바이너리 .doc, 이미지, 그 밖의 형식은 지원하지 않는다 → `skipped / unsupported`
 *  - 크기 상한(MAX_FILE_BYTES), 글자 수 상한(MAX_EXTRACT_CHARS).
 *  - 글자 층이 없는 PDF: 쪽당 글자 수가 PDF_MIN_CHARS_PER_PAGE보다 적으면 "글자를 읽을 수 없음"으로 실패 처리한다(색인하지 않는다).
 * 실패는 예외로 던지지 않고 상태로 돌려준다. 이유는 코드로만 남긴다(문서 내용을 넣지 않는다).
 */
import { CONVERT_EXT, MAX_EXTRACT_CHARS, MAX_FILE_BYTES, PDF_MIN_CHARS_PER_PAGE, SUPPORTED_EXT } from "../constants";
import { cleanText } from "./pure";

export type ExtractReason = "unsupported" | "too_large" | "empty" | "unreadable_pdf" | "corrupt" | "convert_empty";
export type ExtractResult =
  | { status: "ok"; text: string; truncated: boolean }
  | { status: "convert" } // 문서: 변환 워크플로로 보낸다
  | { status: "skipped"; reason: ExtractReason }
  | { status: "failed"; reason: ExtractReason };

export const extOf = (name: string) => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim()); return m ? m[1].toLowerCase() : ""; };
export const isSupported = (name: string) => (SUPPORTED_EXT as readonly string[]).includes(extOf(name));
/** 플랫폼의 문서 변환을 거쳐야 하는 형식인가 */
export const needsConvert = (name: string) => (CONVERT_EXT as readonly string[]).includes(extOf(name));
/** 저장할 글: 공통 정리(NFC, 제어 문자 제거)에 BOM 제거를 더한다 */
export const cleanExtracted = (s: string) => cleanText(s).replace(/\ufeff/g, "");

const dec = new TextDecoder("utf-8");

export async function extractText(name: string, bytes: Uint8Array, opts: { maxBytes?: number; maxChars?: number } = {}): Promise<ExtractResult> {
  const ext = extOf(name);
  if (!isSupported(name)) return { status: "skipped", reason: "unsupported" };
  if (bytes.byteLength > (opts.maxBytes ?? MAX_FILE_BYTES)) return { status: "skipped", reason: "too_large" };
  if (bytes.byteLength === 0) return { status: "skipped", reason: "empty" };
  if (needsConvert(name)) return { status: "convert" };
  const maxChars = opts.maxChars ?? MAX_EXTRACT_CHARS;
  let read: { text: string; truncated: boolean };
  try { read = decode(bytes, maxChars); } catch { return { status: "failed", reason: "corrupt" }; }
  let text = cleanExtracted(read.text), truncated = read.truncated;
  if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; }
  if (!text.trim()) return { status: "skipped", reason: "empty" };
  return { status: "ok", text, truncated };
}

// ── 플랫폼 변환의 결과 ───────────────────────────────
export type ConvertedDocument = { text?: string; markdown?: string; warnings?: string[]; providerTrace?: { provider?: string } };
export type Converted = { status: "ok"; text: string; removed: number } | { status: "failed"; reason: ExtractReason };
/** 변환기가 문서 속 그림 자리에 남기는 표시. 파일은 오지 않으므로 색인에 넣지 않는다 */
const IMAGE_MARK = /!\[image\]\(image_\d+\.[A-Za-z0-9]+\)/g;
/** 플랫폼의 글 읽기(local_text)가 PDF의 쪽마다 남기는 표시 `-- 1 of 3 --` */
const PAGE_MARK = /^-- \d+ of (\d+) --$/gm;

/**
 * 변환 결과를 색인할 글로 바꾼다. 표와 제목 구조가 있는 `markdown`을 쓴다. `removed`는 변환기가 머리글·바닥글 등으로 보고 뺀 수다.
 * 글자 층이 없는 PDF는 변환이 **오류 없이 쪽 표시만** 돌려주므로(2026-11-28 dev) 표시를 뺀 글의 양으로 판정한다.
 */
export function fromConversion(ext: string, r: ConvertedDocument): Converted {
  let raw = String(r.markdown || r.text || "").replace(IMAGE_MARK, ""), pages = 1;
  if (ext === "pdf" && r.providerTrace?.provider === "local_text") {
    for (const m of raw.matchAll(PAGE_MARK)) pages = Math.max(pages, Number(m[1]));
    raw = raw.replace(PAGE_MARK, "");
  }
  const text = cleanExtracted(raw).replace(/\n{3,}/g, "\n\n").trim();
  if (ext === "pdf" && text.replace(/\s+/g, "").length < pages * PDF_MIN_CHARS_PER_PAGE) return { status: "failed", reason: "unreadable_pdf" };
  if (!text) return { status: "failed", reason: "convert_empty" };
  const removed = (r.warnings ?? []).reduce((n, w) => n + Number(/\[HIDDEN_TEXT_FILTERED\]\D*(\d+)/.exec(String(w))?.[1] ?? 0), 0);
  return { status: "ok", text, removed };
}

/** 다시 해도 결과가 같은 변환 실패의 이유. `null`이면 다시 해 볼 실패다. 오류 코드는 문서 변환 안내의 것이다 */
export function conversionFailure(ext: string, e: unknown): ExtractReason | null {
  const code = String((e as any)?.code ?? (e as any)?.cause?.code ?? ""), message = String((e as Error)?.message ?? "");
  const noText: ExtractReason = ext === "pdf" ? "unreadable_pdf" : "convert_empty";
  if (code === "DOCUMENT_UNSUPPORTED_TYPE") return "unsupported";
  if (code === "DOCUMENT_TOO_LARGE") return "too_large";
  if (["DOCUMENT_PAID_FALLBACK_REQUIRED", "DOCUMENT_EXTERNAL_PROVIDER_REQUIRED", "DOCUMENT_PROVIDER_EMPTY_OUTPUT"].includes(code)) return noText;
  // 손상 파일은 일시 오류와 같은 코드로 오고 메시지에 변환기의 거절이 담긴다(2026-11-28 dev)
  if (code === "DOCUMENT_PROVIDER_ERROR" && message.includes("UNSUPPORTED_FORMAT")) return "corrupt";
  return null;
}

// ── 글 파일 ───────────────────────────────────────
function decode(bytes: Uint8Array, maxChars: number): { text: string; truncated: boolean } {
  const limit = maxChars * 3 + 4, truncated = bytes.byteLength > limit, part = truncated ? bytes.subarray(0, limit) : bytes;
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(part), truncated }; }
  catch {
    if (truncated) return { text: dec.decode(part), truncated }; // 잘린 끝 때문에 실패했을 수 있다
    try { return { text: new TextDecoder("euc-kr", { fatal: true }).decode(part), truncated }; } catch { throw new Error("인코딩을 알 수 없습니다"); } // 한글 윈도 파일(CP949)
  }
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const unxml = (s: string) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, g: string) => {
  if (g[0] === "#") { const n = g[1] === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); try { return String.fromCodePoint(n); } catch { return ""; } }
  return ENTITY[g] ?? m;
});
/** HTML(docx를 바꾼 것, Cloudflare가 준 웹 쪽)에서 글자만 남긴다. 제목은 `#`로, 표의 줄은 ` | `로 잇는다. 스크립트와 스타일은 버린다 */
export function htmlToText(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "");
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, inner: string) => `\n\n${"#".repeat(Number(n))} ${inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()}\n\n`);
  s = s.replace(/<\/(td|th)>\s*<(td|th)\b[^>]*>/gi, " | ").replace(/<\/tr>/gi, "\n").replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|section|article|ul|ol|table|blockquote|pre|header|footer)>/gi, "\n\n");
  s = unxml(s.replace(/<[^>]+>/g, ""));
  return s.split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
