/**
 * gencow/mcp.ts — 원격 MCP 서버 (Streamable HTTP, JSON-RPC, 무상태)
 *
 * 인증: `Authorization: Bearer blog_...` (운영자가 /admin에서 발급한 API 토큰).
 * Gencow 세션 인증은 쓰지 않으므로 라우트는 allowAnonymous이고, 토큰 검증을 이 파일이 직접 한다.
 * 모든 쓰기는 토큰 소유자(운영자)의 권한으로 실행된다.
 */
import { and, desc, eq, ne } from "drizzle-orm";
import { cleanTags, normalizeSlug } from "./posts";
import { originOf as oauthOrigin } from "./oauth";
import { httpRoute } from "./runtime";
import { apiTokens, posts } from "./schema";
import { sha256Hex } from "./tokens";

type Ctx = any;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const PROTOCOL = "2025-06-18";

// ── 도구 정의 ─────────────────────────────────────────
const str = (description: string) => ({ type: "string", description });
const TOOLS = [
  {
    name: "list_posts",
    description: "블로그 글 목록(최신순). 초안과 발행 글을 모두 볼 수 있다.",
    inputSchema: { type: "object", properties: { status: { type: "string", enum: ["all", "draft", "published"] }, limit: { type: "number" } } },
  },
  {
    name: "get_post",
    description: "글 하나를 id 또는 slug로 읽는다(본문 마크다운 포함).",
    inputSchema: { type: "object", properties: { id: { type: "number" }, slug: str("글 주소") } },
  },
  {
    name: "upload_image",
    description: "이미지를 블로그 저장소에 올리고, 글 본문에 넣을 마크다운(`![](url)`)을 돌려준다. url(https) 또는 base64 중 하나를 준다. PNG/JPG/GIF/WebP/AVIF, 8MB 이하.",
    inputSchema: {
      type: "object",
      properties: { url: str("https 이미지 주소"), base64: str("base64 인코딩된 이미지(data: 접두사 가능)"), mime_type: str("base64일 때 image/png 등"), alt: str("대체 텍스트") },
    },
  },
  {
    name: "create_post",
    description: "새 글을 만든다. body는 마크다운이며 upload_image가 돌려준 이미지 마크다운을 넣을 수 있다. publish=true면 바로 발행하고, 기본은 초안이다. slug를 생략하면 제목에서 만든다.",
    inputSchema: {
      type: "object",
      required: ["title", "body"],
      properties: { title: str("제목"), body: str("마크다운 본문"), slug: str("주소(선택)"), summary: str("요약(선택)"), tags: { type: "array", items: { type: "string" } }, publish: { type: "boolean" } },
    },
  },
  {
    name: "update_post",
    description: "기존 글을 고친다. 준 필드만 바뀐다. publish=true면 발행, false면 초안으로 되돌린다.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "number" }, title: str("제목"), body: str("마크다운 본문"), slug: str("주소"), summary: str("요약"), tags: { type: "array", items: { type: "string" } }, publish: { type: "boolean" } },
    },
  },
];

// ── 도구 구현 ─────────────────────────────────────────
class ToolError extends Error {}

function postUrl(origin: string, slug: string) {
  return `${origin}/posts/${encodeURIComponent(slug)}`;
}

async function uniqueSlug(ctx: Ctx, base: string, selfId?: number) {
  const root = normalizeSlug(base) || `post-${Date.now().toString(36)}`;
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? root : `${root}-${i + 1}`;
    const filters = selfId ? and(eq(posts.slug, slug), ne(posts.id, selfId)) : eq(posts.slug, slug);
    const [dup] = await ctx.db.select({ id: posts.id }).from(posts).where(filters).limit(1);
    if (!dup) return slug;
  }
  throw new ToolError("사용 가능한 주소를 만들지 못했습니다. slug를 직접 지정하세요.");
}

function isBlockedHost(host: string) {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h.startsWith("[") || h.includes(":")) return true; // IPv6 리터럴
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  return !h.includes(".");
}

async function readImage(args: any): Promise<{ bytes: Uint8Array; type: string }> {
  if (args.url) {
    let u: URL;
    try { u = new URL(String(args.url)); } catch { throw new ToolError("url 형식이 올바르지 않습니다."); }
    if (u.protocol !== "https:" || u.port || isBlockedHost(u.hostname)) throw new ToolError("공개된 https 주소(기본 포트)만 가져올 수 있습니다.");
    const res = await fetch(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new ToolError(`이미지를 가져오지 못했습니다 (HTTP ${res.status}). 리다이렉트는 따라가지 않습니다.`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_IMAGE_BYTES) throw new ToolError("이미지는 8MB 이하만 올릴 수 있습니다.");
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { bytes, type };
  }
  if (args.base64) {
    let raw = String(args.base64);
    let type = String(args.mime_type ?? "").toLowerCase();
    const m = raw.match(/^data:([^;,]+);base64,/);
    if (m) { type = m[1].toLowerCase(); raw = raw.slice(m[0].length); }
    let bin: string;
    try { bin = atob(raw.replace(/\s/g, "")); } catch { throw new ToolError("base64를 해석하지 못했습니다."); }
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return { bytes, type };
  }
  throw new ToolError("url 또는 base64 중 하나가 필요합니다.");
}

const TOOL_IMPL: Record<string, (ctx: Ctx, args: any, owner: string, origin: string) => Promise<unknown>> = {
  async list_posts(ctx, a, _o, origin) {
    const status = a.status === "draft" || a.status === "published" ? a.status : null;
    const rows = await ctx.db
      .select({ id: posts.id, slug: posts.slug, title: posts.title, status: posts.status, summary: posts.summary, tags: posts.tags, publishedAt: posts.publishedAt, updatedAt: posts.updatedAt })
      .from(posts)
      .where(status ? eq(posts.status, status) : undefined)
      .orderBy(desc(posts.updatedAt))
      .limit(Math.min(Math.max(Number(a.limit) || 20, 1), 100));
    return rows.map((r: any) => ({ ...r, url: r.status === "published" ? postUrl(origin, r.slug) : null }));
  },

  async get_post(ctx, a, _o, origin) {
    const filter = a.id ? eq(posts.id, Number(a.id)) : a.slug ? eq(posts.slug, String(a.slug)) : null;
    if (!filter) throw new ToolError("id 또는 slug가 필요합니다.");
    const [r] = await ctx.db.select().from(posts).where(filter).limit(1);
    if (!r) throw new ToolError("글을 찾을 수 없습니다.");
    return { ...r, url: r.status === "published" ? postUrl(origin, r.slug) : null };
  },

  async upload_image(ctx, a) {
    const { bytes, type } = await readImage(a);
    if (!IMAGE_TYPES.has(type)) throw new ToolError("PNG, JPG, GIF, WebP, AVIF 이미지만 올릴 수 있습니다.");
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new ToolError("이미지는 8MB 이하여야 합니다.");
    const ext = type.split("/")[1] === "jpeg" ? "jpg" : type.split("/")[1];
    const storageId = await ctx.storage.storeBuffer(Buffer.from(bytes), `blog-image.${ext}`, type, { visibility: "public" });
    const url = ctx.storage.getPublicUrl(storageId) as string;
    const alt = String(a.alt ?? "이미지").replace(/[\[\]\n]/g, " ").trim() || "이미지";
    return { url, markdown: `![${alt}](${url})` };
  },

  async create_post(ctx, a, owner, origin) {
    const title = String(a.title ?? "").trim();
    const body = String(a.body ?? "");
    if (!title || !body.trim()) throw new ToolError("title과 body가 필요합니다.");
    const slug = await uniqueSlug(ctx, a.slug ? String(a.slug) : title);
    const publish = a.publish === true;
    const now = new Date();
    const [row] = await ctx.db
      .insert(posts)
      .values({
        slug,
        title: title.slice(0, 200),
        body: body.slice(0, 200_000),
        summary: a.summary ? String(a.summary).trim().slice(0, 500) : null,
        tags: cleanTags(Array.isArray(a.tags) ? a.tags.map(String) : []),
        status: publish ? "published" : "draft",
        publishedAt: publish ? now : null,
        userId: owner,
      })
      .returning({ id: posts.id });
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    return { id: row.id, slug, status: publish ? "published" : "draft", url: publish ? postUrl(origin, slug) : null, edit_hint: publish ? undefined : "초안입니다. publish=true로 update_post를 호출하면 발행됩니다." };
  },

  async update_post(ctx, a, _o, origin) {
    const id = Number(a.id);
    const [cur] = await ctx.db.select().from(posts).where(eq(posts.id, id)).limit(1);
    if (!cur) throw new ToolError("글을 찾을 수 없습니다.");
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (a.title !== undefined) patch.title = String(a.title).slice(0, 200);
    if (a.body !== undefined) patch.body = String(a.body).slice(0, 200_000);
    if (a.summary !== undefined) patch.summary = String(a.summary).trim() ? String(a.summary).trim().slice(0, 500) : null;
    if (a.tags !== undefined) patch.tags = cleanTags(Array.isArray(a.tags) ? a.tags.map(String) : []);
    if (a.slug !== undefined) {
      const s = normalizeSlug(String(a.slug));
      if (!s) throw new ToolError("slug가 비어 있습니다.");
      const [dup] = await ctx.db.select({ id: posts.id }).from(posts).where(and(eq(posts.slug, s), ne(posts.id, id))).limit(1);
      if (dup) throw new ToolError("이미 사용 중인 주소입니다.");
      patch.slug = s;
    }
    const next = { ...cur, ...patch } as any;
    if (a.publish === true) {
      if (!String(next.title).trim() || !String(next.body).trim()) throw new ToolError("제목과 본문이 있어야 발행할 수 있습니다.");
      patch.status = "published";
      patch.publishedAt = cur.publishedAt ?? new Date();
    } else if (a.publish === false) {
      patch.status = "draft";
    }
    await ctx.db.update(posts).set(patch).where(eq(posts.id, id));
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    const status = (patch.status as string) ?? cur.status;
    const slug = (patch.slug as string) ?? cur.slug;
    return { id, slug, status, url: status === "published" ? postUrl(origin, slug) : null };
  },
};

// ── JSON-RPC ──────────────────────────────────────────
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, body, headers });
const rpcError = (id: unknown, code: number, message: string) => json(200, { jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function header(request: any, name: string): string {
  const h = request.headers ?? {};
  return String(h[name] ?? h[name.toLowerCase()] ?? "");
}

async function authenticate(ctx: Ctx, request: any): Promise<string | null> {
  const m = header(request, "authorization").match(/^Bearer\s+(blog_[A-Za-z0-9_-]{20,})$/);
  if (!m) return null;
  const [row] = await ctx.db.select().from(apiTokens).where(eq(apiTokens.tokenHash, await sha256Hex(m[1]))).limit(1);
  if (!row || row.revokedAt) return null;
  ctx.db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.id)).then(() => {}, () => {});
  return row.userId as string;
}

export const mcp = httpRoute.post
  .path("/api/mcp")
  .allowAnonymous()
  .handler(async ({ context: ctx, request }: { context: Ctx; request: any }) => {
    const owner = await authenticate(ctx, request);
    if (!owner) {
      return json(401, { error: "unauthorized", message: "유효한 토큰이 필요합니다. OAuth로 연결하거나 블로그 /admin 에서 API 토큰을 발급하세요." }, {
        "WWW-Authenticate": `Bearer realm="blog-mcp", resource_metadata="${oauthOrigin(request)}/api/oauth/resource-metadata"`,
      });
    }
    let msg: any;
    try { msg = await request.json(); } catch { return rpcError(null, -32700, "Parse error"); }
    if (Array.isArray(msg)) return rpcError(null, -32600, "batch는 지원하지 않습니다.");
    const { id, method, params } = msg ?? {};
    const origin = oauthOrigin(request);

    if (id === undefined) return json(202, {}); // notification
    switch (method) {
      case "initialize":
        return json(200, { jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "blog", version: "0.1.0" }, instructions: "블로그 글쓰기 도구. 그림이 필요하면 upload_image로 올린 뒤 돌려받은 markdown을 본문에 넣고 create_post를 호출한다. 기본은 초안이며 publish=true일 때만 공개된다." } });
      case "ping":
        return json(200, { jsonrpc: "2.0", id, result: {} });
      case "tools/list":
        return json(200, { jsonrpc: "2.0", id, result: { tools: TOOLS } });
      case "tools/call": {
        const impl = TOOL_IMPL[params?.name];
        if (!impl) return rpcError(id, -32602, `알 수 없는 도구: ${params?.name}`);
        try {
          const out = await impl(ctx, params?.arguments ?? {}, owner, origin);
          return json(200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] } });
        } catch (e) {
          const text = e instanceof ToolError ? e.message : "도구 실행 중 오류가 발생했습니다.";
          if (!(e instanceof ToolError)) console.error("[mcp] tool error", e);
          return json(200, { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text }] } });
        }
      }
      default:
        return rpcError(id, -32601, `지원하지 않는 메서드: ${method}`);
    }
  });

/** Streamable HTTP는 GET(서버 알림용 SSE)을 선택적으로 지원한다. 이 서버는 지원하지 않으므로 405로 알린다. */
const notSupported = async () =>
  json(405, { error: "method_not_allowed", message: "이 MCP 서버는 POST만 받습니다." }, { Allow: "POST" });
export const mcpGet = httpRoute.get.path("/api/mcp").allowAnonymous().handler(notSupported);
