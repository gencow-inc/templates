import { and, desc, eq, ne } from "drizzle-orm";
import { v } from "@gencow/core";
import { procedure } from "./runtime";
import { posts } from "./schema";
import { user } from "./schema-auth";

type GencowContext = any;

/** 운영자 = 가장 먼저 가입한 계정. 서버에서만 판정한다. */
async function ownerId(ctx: GencowContext): Promise<string | null> {
  const rows = await ctx.db.select({ id: user.id }).from(user).orderBy(user.createdAt, user.id).limit(1);
  return rows[0]?.id ?? null;
}

async function requireOwner(ctx: GencowContext) {
  const me = ctx.auth.requireAuth() as { id: string };
  const owner = await ownerId(ctx);
  if (!owner || owner !== me.id) throw new Error("운영자만 사용할 수 있습니다.");
  return me;
}

export function normalizeSlug(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function cleanTags(tags: string[]) {
  return [...new Set(tags.map((t) => t.trim().replace(/^#/, "")).filter(Boolean))].slice(0, 10);
}

const publicFields = {
  id: posts.id,
  slug: posts.slug,
  title: posts.title,
  summary: posts.summary,
  tags: posts.tags,
  publishedAt: posts.publishedAt,
};

export const listPublished = procedure.query
  .name("posts.listPublished")
  .allowAnonymous()
  .input(v.object({ refreshKey: v.optional(v.number()) }))
  .handler(async ({ context: ctx }) => {
    return ctx.db
      .select(publicFields)
      .from(posts)
      .where(eq(posts.status, "published"))
      .orderBy(desc(posts.publishedAt), desc(posts.id))
      .limit(200);
  });

export const getBySlug = procedure.query
  .name("posts.getBySlug")
  .allowAnonymous()
  .input(v.object({ slug: v.string() }))
  .handler(async ({ context: ctx, input }) => {
    const rows = await ctx.db
      .select({ ...publicFields, body: posts.body })
      .from(posts)
      .where(and(eq(posts.slug, input.slug), eq(posts.status, "published")))
      .limit(1);
    return rows[0] ?? null;
  });

/** 관리 화면이 로그인 상태와 운영자 여부를 알기 위한 조회. */
export const me = procedure.query
  .name("posts.me")
  .input(v.object({ refreshKey: v.optional(v.number()) }))
  .handler(async ({ context: ctx }) => {
    const u = ctx.auth.requireAuth() as { id: string };
    const owner = await ownerId(ctx);
    return { isOwner: owner === u.id };
  });

export const adminList = procedure.query
  .name("posts.adminList")
  .input(v.object({ refreshKey: v.optional(v.number()) }))
  .handler(async ({ context: ctx }) => {
    await requireOwner(ctx);
    return ctx.db
      .select({ ...publicFields, status: posts.status, updatedAt: posts.updatedAt })
      .from(posts)
      .orderBy(desc(posts.updatedAt));
  });

export const adminGet = procedure.query
  .name("posts.adminGet")
  .input(v.object({ id: v.number() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const rows = await ctx.db.select().from(posts).where(eq(posts.id, input.id)).limit(1);
    return rows[0] ?? null;
  });

export const create = procedure.mutation
  .name("posts.create")
  .input(v.object({}))
  .handler(async ({ context: ctx }) => {
    const me = await requireOwner(ctx);
    const slug = `draft-${Date.now().toString(36)}`;
    const [row] = await ctx.db.insert(posts).values({ slug, userId: me.id }).returning({ id: posts.id });
    ctx.realtime?.invalidate?.(["posts.adminList"]);
    return { id: row.id as number };
  });

export const save = procedure.mutation
  .name("posts.save")
  .input(v.object({
    id: v.number(),
    title: v.string(),
    body: v.string(),
    slug: v.string(),
    summary: v.string(),
    tags: v.array(v.string()),
  }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const slug = normalizeSlug(input.slug);
    if (!slug) throw new Error("주소(slug)를 입력하세요.");
    const [dup] = await ctx.db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.slug, slug), ne(posts.id, input.id)))
      .limit(1);
    if (dup) throw new Error("이미 사용 중인 주소입니다. 다른 주소를 입력하세요.");
    const rows = await ctx.db
      .update(posts)
      .set({
        title: input.title.slice(0, 200),
        body: input.body.slice(0, 200_000),
        slug,
        summary: input.summary.trim() ? input.summary.trim().slice(0, 500) : null,
        tags: cleanTags(input.tags),
        updatedAt: new Date(),
      })
      .where(eq(posts.id, input.id))
      .returning({ id: posts.id, status: posts.status });
    if (!rows[0]) throw new Error("글을 찾을 수 없습니다.");
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    return { id: rows[0].id as number, slug };
  });

export const publish = procedure.mutation
  .name("posts.publish")
  .input(v.object({ id: v.number() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const [row] = await ctx.db.select().from(posts).where(eq(posts.id, input.id)).limit(1);
    if (!row) throw new Error("글을 찾을 수 없습니다.");
    if (!row.title.trim() || !row.body.trim() || !row.slug.trim()) {
      throw new Error("제목, 주소, 본문이 모두 있어야 발행할 수 있습니다.");
    }
    await ctx.db
      .update(posts)
      .set({ status: "published", publishedAt: row.publishedAt ?? new Date(), updatedAt: new Date() })
      .where(eq(posts.id, input.id));
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    return { ok: true };
  });

export const unpublish = procedure.mutation
  .name("posts.unpublish")
  .input(v.object({ id: v.number() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    await ctx.db.update(posts).set({ status: "draft", updatedAt: new Date() }).where(eq(posts.id, input.id));
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    return { ok: true };
  });

export const remove = procedure.mutation
  .name("posts.remove")
  .input(v.object({ id: v.number() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    await ctx.db.delete(posts).where(eq(posts.id, input.id));
    ctx.realtime?.invalidate?.(["posts.adminList", "posts.listPublished", "posts.getBySlug"]);
    return { ok: true };
  });

export { requireOwner };
