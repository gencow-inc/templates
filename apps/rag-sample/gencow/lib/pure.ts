/**
 * gencow/lib/pure.ts — 의존성 없는 순수 함수. 암호(해시, HMAC), 글자 정리, 두 글자 토큰.
 */
const enc = new TextEncoder();

// ── 암호 ─────────────────────────────────────────────
export const toHex = (buf: ArrayBuffer | Uint8Array) => [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const rand = (n = 24) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256Hex(text: string) { return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text))); }
export async function sha256Bytes(bytes: Uint8Array) { return toHex(await crypto.subtle.digest("SHA-256", bytes as BufferSource)); }
export async function hmacB64url(key: string | Uint8Array, text: string) {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? enc.encode(key) : key) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text))));
}
/** 상수 시간 문자열 비교 */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// ── 환경과 주소 ──────────────────────────────────────
export const env = (k: string): string | undefined => (globalThis as any).process?.env?.[k] || undefined;
export const appPublicUrl = (): string => String(env("APP_PUBLIC_URL") ?? "").replace(/\/$/, "");

// ── 이름·글자 ────────────────────────────────────────
export const nfc = (s: string) => s.normalize("NFC");
export function cleanName(name: string): string {
  return nfc(name).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
/** 파일 이름의 경로 글자까지 지운다 */
export const cleanFileName = (name: string) => cleanName(name.replace(/[\\/:*?"<>|]/g, " "));
/** 저장할 글: NFC, NUL과 제어 문자 제거(줄바꿈·탭은 남긴다) */
export const cleanText = (s: string) => nfc(s).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
export const isBlank = (s: string | null | undefined) => !s || !s.replace(/[\s\u200b\u200c\u200d\ufeff]/g, "");
export const isEmail = (s: string) => /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/.test(s);
/** 글자 수. 이모지처럼 두 단위인 글자는 하나로 센다 */
export const charLength = (s: string) => [...s].length;
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

// ── Q&A 질문 키 ──────────────────────────────────────
/** 질문을 비교하는 키: NFC, 소문자, 공백·문장부호 제거 */
export const qaKey = (q: string) => nfc(q).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// ── 시간·수 ──────────────────────────────────────────
export const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
export const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
/** 시간대의 날짜(YYYY-MM-DD) */
export function dayIn(tz: string, at: number | Date = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
/** 시간대의 그날 0시를 UTC 시각으로. 서머타임이 없는 Asia/Seoul을 전제로 하지 않고 어긋남을 계산한다 */
export function dayStartUtc(tz: string, day: string): Date {
  const guess = Date.parse(day + "T00:00:00Z");
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(guess);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess;
  return new Date(guess - offset);
}

// ── CSV ─────────────────────────────────────────────
/** 수식 주입을 막는다: =, +, -, @, 탭, 줄바꿈으로 시작하는 칸 앞에 '를 붙인다 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r\n]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** UTF-8 BOM이 붙은 CSV */
export const toCsv = (rows: unknown[][]) => "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

// ── 키워드 검색의 두 글자 토큰 ──
/**
 * 한국어 형태소 분석이 없어서, 한글 낱말을 겹치는 두 글자 조각으로 나눠 색인하고 질문도 같은 방식으로 나눈다.
 * "환불은"과 "환불하려면"이 둘 다 "환불"을 내므로 조사와 어미가 달라도 맞는다. 한글이 없는 낱말(영문, 숫자)은 통째로 둔다.
 */
export const KW_PARTICLES = ["에서는", "으로는", "에서", "으로", "에게", "까지", "부터", "이나", "이란", "은", "는", "이", "가", "을", "를", "의", "에", "도", "로", "와", "과", "만", "나"];
/** 질문에서만 거르는 낱말: 묻는 말과 맺는 말. 문서 쪽 색인에서는 거르지 않는다(목록을 고쳐도 색인을 다시 만들지 않는다) */
export const KW_STOPWORDS = new Set("어떻게 어떤 무엇 뭐 뭐야 언제 어디 어디서 누가 누구 얼마 얼마나 몇 왜 있어 있나 있나요 있는지 되나 되나요 돼 되는지 해 해야 하나 하나요 하는지 알려줘 알려 주세요 인가요 인지 건가요 그럼 그러면 그건 그때 그날 그거 이거 저거 거야 것 수 좀 혹시 대해 관해 대한 관한 경우 때 및 또는 그리고".split(" "));
const kwWords = (s: string) => s.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && w.length <= 40);
const hasHangul = (w: string) => /[가-힣]/.test(w);
/** 낱말 하나의 토큰. 한글이 든 낱말은 두 글자 조각(한 글자 낱말은 버린다), 그 밖은 통째 */
export function kwGrams(w: string): string[] {
  if (!hasHangul(w)) return [w];
  if (w.length < 2) return [];
  const out: string[] = [];
  for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  return out;
}
/** 문서 쪽: 색인에 넣을 글(토큰을 빈칸으로 이은 것). `to_tsvector('simple', …)`에 넘긴다 */
export const bigramText = (text: string) => kwWords(text).flatMap(kwGrams).join(" ");
/** 질문 쪽: 불용어를 거르고 끝의 조사를 뗀 뒤 같은 방식으로 나눈다. 겹치는 토큰은 한 번만, 최대 `cap`개 */
export function bigramQueryTerms(q: string, cap = 48): string[] {
  const strip = (w: string) => { if (/[가-힣]$/.test(w)) for (const p of KW_PARTICLES) if (w.length > p.length + 1 && w.endsWith(p)) return w.slice(0, -p.length); return w; };
  const ws = kwWords(q).filter((w) => !KW_STOPWORDS.has(w)).map(strip).filter((w) => !KW_STOPWORDS.has(w));
  return [...new Set(ws.flatMap(kwGrams))].slice(0, cap);
}
