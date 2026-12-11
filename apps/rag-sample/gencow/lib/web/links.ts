/**
 * gencow/lib/web/links.ts — 주소의 형식 확인, 링크 찾기, 읽는 범위와 포함·제외 규칙, 본문 뽑기(crawler-interface 3.3·3.4·4.2).
 * 네트워크를 부르지 않는 순수 함수뿐이다.
 * **여기의 형식 확인은 접속의 방어선이 아니다.** 앱은 웹페이지에 직접 접속하지 않는다. 접속과 robots는 Cloudflare `/crawl`이 하고,
 * 받은 결과의 호스트와 넘겨 보내기는 lib/web/verify.ts가 확인한다.
 */
import { WEB_LINKS_MAX, WEB_PAGE_TITLE_MAX, WEB_RULES_MAX, WEB_RULE_MAX, WEB_URL_MAX } from "../../constants";
import { htmlToText, unxml } from "../extract";
import { cleanName, cleanText, nfc } from "../pure";

/** 읽을 수 있는 꼴인가: http·https, 계정 정보 없음, 기본 포트. 아니면 null */
export function readableUrl(raw: string, base?: string): URL | null {
  let u: URL;
  try { u = new URL(raw, base); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password || u.port || !u.hostname) return null;
  return u.href.length > WEB_URL_MAX ? null : u;
}
/** 사람이 넣은 시작 주소. 스킴이 없으면 https를 붙인다. `#` 뒤는 남긴다(해시 라우팅) */
export function startUrlOf(raw: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s || /\s/.test(s)) return null;
  // `host:8443`은 스킴이 아니다(포트가 붙은 주소로 보고 거절한다)
  return readableUrl(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) ? s : `https://${s}`)?.href ?? null;
}
const hostName = (u: URL) => u.hostname.replace(/\.$/, "").toLowerCase();
export const hostOf = (url: string): string => { try { return hostName(new URL(url)); } catch { return ""; } };

const dropTracking = (u: URL) => {
  const names = [...u.searchParams.keys()].filter((k) => k.toLowerCase().startsWith("utm_"));
  if (!names.length) return u;
  // searchParams로 다시 쓰면 나머지 질의의 표기가 바뀐다. 원문에서 utm_ 칸만 뺀다
  const rest = u.search.slice(1).split("&").filter((part) => part && !/^utm_/i.test(part));
  u.search = rest.length ? `?${rest.join("&")}` : "";
  return u;
};
/**
 * 같은 쪽인지 견주는 열쇠: 스킴(http에서 https로 올라간 것은 같다), 경로 끝의 `/`, `utm_*`를 뺀다. 질의 문자열은 `includeQuery`일 때만 넣는다.
 * `#` 뒤는 해시 라우팅 꼴(`#/`, `#!`)일 때만 넣는다(시작 주소만 `#`을 가진다)
 */
export function pageKey(url: string, includeQuery: boolean): string {
  try {
    const u = dropTracking(new URL(url));
    return `${hostName(u)}${u.pathname.replace(/\/+$/, "")}${includeQuery ? u.search : ""}${/^#[!/]/.test(u.hash) ? u.hash : ""}`;
  } catch { return url; }
}
export const pathOf = (url: string) => { try { const u = new URL(url); return `${u.pathname}${u.search}`; } catch { return url; } };
export const shortUrl = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

// ── 포함·제외 규칙 ───────────────────────────
const decoded = (s: string) => { try { return nfc(decodeURI(s)); } catch { return s; } };
/** 한 줄에 하나. 정규식은 받지 않고 `*`만 특별하다. 전체 주소를 붙여 넣으면 경로만 남긴다 */
export function cleanRules(lines: readonly string[]): string[] {
  const out = new Set<string>();
  for (const line of lines) {
    let s = String(line).trim().replace(/^https?:\/\/[^/]*/i, "");
    if (!s) continue;
    if (!s.startsWith("/") && !s.startsWith("*")) s = `/${s}`;
    out.add(s.slice(0, WEB_RULE_MAX));
    if (out.size >= WEB_RULES_MAX) break;
  }
  return [...out];
}
/** `*`만 있는 와일드카드. 되돌아가기가 한 겹이라 긴 입력에도 느려지지 않는다 */
export function wildcard(pattern: string, text: string): boolean {
  let p = 0, t = 0, star = -1, mark = 0;
  while (t < text.length) {
    if (pattern[p] === "*") { star = p++; mark = t; }
    else if (pattern[p] === text[t]) { p++; t++; }
    else if (star >= 0) { p = star + 1; t = ++mark; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}
/** 규칙은 경로와 견준다. `?`가 든 규칙만 질의 문자열까지 본다. 경로 끝의 `/`는 있으나 없으나 맞는다 */
function ruleMatches(rule: string, url: URL): boolean {
  const path = decoded(url.pathname), tail = rule.includes("?") ? decoded(url.search) : "";
  const pattern = decoded(rule), bare = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return wildcard(pattern, path + tail) || wildcard(pattern, bare + tail);
}
/** 규칙에 걸러지는 주소인가. 제외가 우선이고, 포함이 비면 모두 포함이다. 시작 주소에는 부르지 않는다 */
export function ruledOut(url: string, include: readonly string[], exclude: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return true; }
  if (exclude.some((r) => ruleMatches(r, u))) return true;
  return include.length > 0 && !include.some((r) => ruleMatches(r, u));
}

// ── HTML에서 꺼내는 것 ──────────────────────────────
export function titleOf(html: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? cleanName(unxml(m[1].replace(/<[^>]+>/g, ""))).slice(0, WEB_PAGE_TITLE_MAX) : "";
}
/** 내려받지 않을 링크의 확장자(HTML이 아닌 것) */
const SKIP_EXT = /\.(pdf|zip|gz|tgz|rar|7z|png|jpe?g|gif|webp|svg|ico|bmp|mp[34]|mov|avi|webm|wav|ogg|css|js|mjs|json|xml|rss|atom|woff2?|ttf|eot|exe|dmg|pkg|apk|docx?|xlsx?|pptx?|hwpx?|csv)$/i;
/** 쪽 안의 링크를 정리한 주소로: `#` 뒤와 `utm_*` 제거, 중복 제거, 읽을 수 있는 꼴만. 범위와 규칙은 부르는 쪽이 건다 */
export function linksOf(html: string, base: string): string[] {
  const out = new Set<string>(), body = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (let m: RegExpExecArray | null; (m = re.exec(body)) && out.size < WEB_LINKS_MAX;) {
    const href = unxml(m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!href || /^(#|mailto:|tel:|javascript:|data:)/i.test(href)) continue;
    const u = readableUrl(href, base);
    if (!u || SKIP_EXT.test(u.pathname)) continue;
    u.hash = "";
    out.add(dropTracking(u).href);
  }
  return [...out];
}
/** 본문이 아닌 자리(메뉴, 옆 칸, 꼬리말)를 뗀다. 태그 이름에 기댄 단순한 방법이다(지식 검색) */
const stripChrome = (html: string) => html.replace(/<(nav|aside|footer)\b[\s\S]*?<\/\1>/gi, " ");
/** 읽은 본문에서 글, 제목, 링크. 링크는 메뉴를 떼기 전의 원문에서 찾는다 */
export function extractPage(body: string, isHtml: boolean, url: string): { text: string; title: string; links: string[] } {
  const text = cleanText(isHtml ? htmlToText(stripChrome(body)) : body).replace(/﻿/g, "").trim();
  const title = (isHtml ? titleOf(body) : "") || decoded(pathOf(url)).slice(0, WEB_PAGE_TITLE_MAX);
  return { text, title, links: isHtml ? linksOf(body, url) : [] };
}
