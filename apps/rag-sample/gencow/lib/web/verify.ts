/**
 * gencow/lib/web/verify.ts — Cloudflare `/crawl`이 준 쪽 하나(record)를 확인하고 우리 관측으로 바꾼다. 받은 것은 믿지 않는다.
 * 모양, 최종 주소의 호스트, https에서 내려가지 않음, 크기. 어긋나면 null이고 부르는 쪽은 "읽지 못함"(덮어쓰기·삭제 없음)으로 다룬다.
 * 쪽 상태(`record.status`)와 까닭(`record.outcome`), HTTP 상태(`metadata.status`)는 Cloudflare 문서(2026-11-29)의 값이다.
 */
import { WEB_MAX_BODY_BYTES } from "../../constants";
import { hostOf, readableUrl } from "./links";

/** 우리가 아는 실패 사유. 이 밖의 값은 "모르는 까닭"이다 */
export const FAIL_REASONS = new Set([
  "not_url", "scheme", "self", "unreachable", "timeout", "redirect_other_site", "login", "forbidden", "not_found", "busy", "http_error", "not_html", "too_large", "robots", "render_failed",
]);
/** 화면에 자세한 까닭을 보이지 않는 사유 */
export const BLOCKED_REASONS = new Set(["not_url", "scheme", "self"]);

export type OkOutcome = { kind: "ok"; url: string; body: string; html: boolean; rendered: boolean; lastModified: string | null };
/** `skip`: 쪽의 관측이 아니다(Cloudflare가 건너뛰었거나 아직 읽지 않았다) */
export type Outcome = OkOutcome | { kind: "fail"; reason: string; known: boolean } | { kind: "skip" };
export type Verified = { url: string; outcome: Outcome };
export type Expectation = { startHost: string; render: boolean };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (reason: string): Outcome => ({ kind: "fail", reason, known: FAIL_REASONS.has(reason) });
/** 사이트가 준 HTTP 상태의 까닭 */
function httpReason(status: number): string {
  if (status === 404 || status === 410) return "not_found";
  if (status === 401) return "login";
  if (status === 403) return "forbidden";
  if (status === 429 || status === 503) return "busy";
  return "http_error";
}
const OUTCOME_REASON: Record<string, string> = {
  robots_disallowed: "robots", crawl_purpose_disallowed: "robots", content_use_disallowed: "robots",
  connection_error: "unreachable", timeout: "timeout", too_large: "too_large", unsupported_content_type: "not_html",
  browser_unavailable: "render_failed", format_generation_error: "render_failed",
};

/** 쪽 하나. 요청한 주소(`url`)가 확인되지 않으면 null */
export function fromRecord(raw: unknown, want: Expectation): Verified | null {
  if (!isObject(raw) || typeof raw.url !== "string") return null;
  const asked = readableUrl(raw.url);
  if (!asked || hostOf(asked.href) !== want.startHost) return null; // 같은 호스트만 따라가게 했다
  const done = (outcome: Outcome): Verified => ({ url: asked.href, outcome });
  const status = String(raw.status ?? ""), outcome = typeof raw.outcome === "string" ? raw.outcome : "";
  const meta = isObject(raw.metadata) ? raw.metadata : {};
  const http = Number.isInteger(meta.status) ? (meta.status as number) : null;
  if (status === "queued" || status === "skipped" || status === "cancelled") return done({ kind: "skip" });
  if (status === "disallowed") return done(fail("robots"));
  if (status === "errored" || (outcome && outcome !== "success")) {
    if (OUTCOME_REASON[outcome]) return done(fail(OUTCOME_REASON[outcome]));
    if (http !== null && http >= 400) return done(fail(httpReason(http)));
    return done(fail("unknown"));
  }
  if (status !== "completed") return null;
  if (http !== null && http >= 400) return done(fail(httpReason(http)));
  if (typeof raw.html !== "string") return done(fail("unknown")); // Cloudflare가 읽지 못한 쪽은 null이다
  // 최종 주소: 같은 호스트여야 하고 https에서 http로 내려가지 않는다
  const final = typeof meta.url === "string" ? readableUrl(meta.url) : asked;
  if (!final) return null;
  if (hostOf(final.href) !== want.startHost) return done(fail("redirect_other_site"));
  if (asked.protocol === "https:" && final.protocol !== "https:") return null;
  if (raw.html.length > WEB_MAX_BODY_BYTES || new TextEncoder().encode(raw.html).byteLength > WEB_MAX_BODY_BYTES) return done(fail("too_large"));
  const lastModified = typeof meta.lastModified === "string" && meta.lastModified.length <= 100 ? meta.lastModified : null;
  return done({ kind: "ok", url: final.href, body: raw.html, html: true, rendered: want.render, lastModified });
}
