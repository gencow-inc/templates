/**
 * gencow/oauth.ts — MCP용 OAuth 2.1 (인가 코드 + PKCE S256, 공개 클라이언트, 동적 등록)
 *
 * 흐름: 클라이언트 등록(/api/oauth/register) → 브라우저가 블로그의 /oauth/authorize 화면으로 이동
 *  → 운영자가 로그인 상태에서 "허용" → `oauth.approve`가 코드를 발급해 클라이언트로 되돌림
 *  → 클라이언트가 /api/oauth/token에서 코드+verifier를 교환 → 액세스 토큰(api_tokens, 폐기 가능)
 * 인가 화면은 정적 SPA의 `/oauth/authorize`다(Gencow 세션이 localStorage 토큰이라 쿠키 인가 서버를 쓰지 않는다).
 */
import { and, eq, isNull } from "drizzle-orm";
import { v } from "@gencow/core";
import { requireOwner } from "./posts";
import { httpRoute, procedure } from "./runtime";
import { apiTokens, oauthClients, oauthCodes } from "./schema";
import { sha256Hex } from "./tokens";

type Ctx = any;
const CODE_TTL_MS = 5 * 60 * 1000;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rand = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, body, headers: { "Cache-Control": "no-store", ...headers } });

function header(request: any, name: string): string {
  const h = request.headers ?? {};
  return String(h[name] ?? h[name.toLowerCase()] ?? "");
}
export function originOf(request: any): string {
  const host = header(request, "x-forwarded-host") || header(request, "host");
  const proto = header(request, "x-forwarded-proto") || "https";
  if (host) return `${host.startsWith("localhost") || host.startsWith("127.") ? "http" : proto}://${host}`;
  return new URL(request.url).origin;
}

function validRedirect(uri: string) {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    return !["javascript:", "data:", "file:", "vbscript:", "blob:"].includes(u.protocol); // 앱용 사용자 지정 스킴
  } catch {
    return false;
  }
}

// ── 메타데이터 ────────────────────────────────────────
export function authServerMetadata(origin: string) {
  return {
    issuer: `${origin}/api/oauth`,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["blog"],
  };
}
export function resourceMetadata(origin: string) {
  return { resource: `${origin}/api/mcp`, authorization_servers: [`${origin}/api/oauth`], bearer_methods_supported: ["header"], scopes_supported: ["blog"] };
}

const meta = (path: string, build: (o: string) => unknown) =>
  httpRoute.get.path(path).allowAnonymous().handler(async ({ request }: { request: any }) => json(200, build(originOf(request)), { "Cache-Control": "public, max-age=300" }));

export const asMeta1 = meta("/api/oauth/.well-known/oauth-authorization-server", authServerMetadata);
export const asMeta2 = meta("/api/oauth/.well-known/openid-configuration", authServerMetadata);
export const resMeta = meta("/api/oauth/resource-metadata", resourceMetadata);

// ── 동적 클라이언트 등록 ──────────────────────────────
export const register = httpRoute.post
  .path("/api/oauth/register")
  .allowAnonymous()
  .handler(async ({ context: ctx, request }: { context: Ctx; request: any }) => {
    let body: any;
    try { body = await request.json(); } catch { return json(400, { error: "invalid_client_metadata" }); }
    const uris: unknown = body?.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === "string" && validRedirect(u))) {
      return json(400, { error: "invalid_redirect_uri", error_description: "redirect_uris가 올바르지 않습니다." });
    }
    const name = String(body?.client_name ?? "MCP 클라이언트").slice(0, 80);
    const clientId = `blogc_${rand(18)}`;
    // 등록은 익명으로 열려 있다. 남용을 줄이려고 클라이언트 수를 제한한다.
    const existing = await ctx.db.select({ id: oauthClients.id }).from(oauthClients).limit(201);
    if (existing.length > 200) return json(429, { error: "too_many_clients" });
    await ctx.db.insert(oauthClients).values({ clientId, name, redirectUris: uris as string[] });
    return json(201, { client_id: clientId, client_name: name, redirect_uris: uris, grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none" });
  });

// ── 인가 화면용 procedure (운영자 로그인 필요) ────────
export const client = procedure.query
  .name("oauth.client")
  .input(v.object({ clientId: v.string() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const [c] = await ctx.db.select().from(oauthClients).where(eq(oauthClients.clientId, input.clientId)).limit(1);
    return c ? { name: c.name as string, redirectUris: c.redirectUris as string[] } : null;
  });

export const approve = procedure.mutation
  .name("oauth.approve")
  .input(v.object({ clientId: v.string(), redirectUri: v.string(), codeChallenge: v.string(), state: v.optional(v.string()) }))
  .handler(async ({ context: ctx, input }) => {
    const me = await requireOwner(ctx);
    const [c] = await ctx.db.select().from(oauthClients).where(eq(oauthClients.clientId, input.clientId)).limit(1);
    if (!c) throw new Error("알 수 없는 클라이언트입니다.");
    if (!(c.redirectUris as string[]).includes(input.redirectUri)) throw new Error("등록되지 않은 redirect_uri입니다.");
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(input.codeChallenge)) throw new Error("code_challenge가 올바르지 않습니다.");
    const code = rand(32);
    await ctx.db.insert(oauthCodes).values({
      codeHash: await sha256Hex(code),
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      userId: me.id,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    });
    const u = new URL(input.redirectUri);
    u.searchParams.set("code", code);
    if (input.state) u.searchParams.set("state", input.state);
    return { redirect: u.toString() };
  });

// ── 토큰 교환 ─────────────────────────────────────────
const err = (error: string, description?: string) => json(400, { error, ...(description ? { error_description: description } : {}) });

export const token = httpRoute.post
  .path("/api/oauth/token")
  .allowAnonymous()
  .handler(async ({ context: ctx, request }: { context: Ctx; request: any }) => {
    const raw = await request.text();
    const p: Record<string, string> = {};
    if (header(request, "content-type").includes("json")) {
      try { Object.assign(p, JSON.parse(raw)); } catch { return err("invalid_request"); }
    } else {
      new URLSearchParams(raw).forEach((val, k) => { p[k] = val; });
    }
    if (p.grant_type !== "authorization_code") return err("unsupported_grant_type");
    if (!p.code || !p.code_verifier || !p.client_id || !p.redirect_uri) return err("invalid_request", "code, code_verifier, client_id, redirect_uri가 필요합니다.");

    const hash = await sha256Hex(p.code);
    const [row] = await ctx.db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, hash)).limit(1);
    if (!row || row.usedAt || new Date(row.expiresAt).getTime() < Date.now()) return err("invalid_grant", "코드가 없거나 만료되었습니다.");
    // 1회용: 먼저 사용 처리하고(동시 요청 방지), 성공한 요청만 계속한다.
    const claimed = await ctx.db.update(oauthCodes).set({ usedAt: new Date() }).where(and(eq(oauthCodes.id, row.id), isNull(oauthCodes.usedAt))).returning({ id: oauthCodes.id });
    if (!claimed[0]) return err("invalid_grant", "이미 사용된 코드입니다.");
    if (row.clientId !== p.client_id || row.redirectUri !== p.redirect_uri) return err("invalid_grant", "client_id 또는 redirect_uri가 다릅니다.");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(p.code_verifier)));
    if (b64url(digest) !== row.codeChallenge) return err("invalid_grant", "PKCE 검증에 실패했습니다.");

    const [c] = await ctx.db.select({ name: oauthClients.name }).from(oauthClients).where(eq(oauthClients.clientId, row.clientId)).limit(1);
    const access = `blog_${rand(32)}`;
    await ctx.db.insert(apiTokens).values({ name: `OAuth: ${c?.name ?? row.clientId}`.slice(0, 60), tokenHash: await sha256Hex(access), prefix: access.slice(0, 11), userId: row.userId });
    ctx.realtime?.invalidate?.(["tokens.list"]);
    return json(200, { access_token: access, token_type: "Bearer", scope: "blog" });
  });
