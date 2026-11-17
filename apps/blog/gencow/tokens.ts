import { desc, eq } from "drizzle-orm";
import { v } from "@gencow/core";
import { requireOwner } from "./posts";
import { procedure } from "./runtime";
import { apiTokens } from "./schema";

export async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "blog_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 토큰 평문은 이 응답에서 한 번만 돌려준다. */
export const create = procedure.mutation
  .name("tokens.create")
  .input(v.object({ name: v.string() }))
  .handler(async ({ context: ctx, input }) => {
    const me = await requireOwner(ctx);
    const name = input.name.trim().slice(0, 60) || "MCP";
    const token = newToken();
    await ctx.db.insert(apiTokens).values({ name, tokenHash: await sha256Hex(token), prefix: token.slice(0, 11), userId: me.id });
    ctx.realtime?.invalidate?.(["tokens.list"]);
    return { token };
  });

export const list = procedure.query
  .name("tokens.list")
  .input(v.object({ refreshKey: v.optional(v.number()) }))
  .handler(async ({ context: ctx }) => {
    await requireOwner(ctx);
    return ctx.db
      .select({ id: apiTokens.id, name: apiTokens.name, prefix: apiTokens.prefix, createdAt: apiTokens.createdAt, lastUsedAt: apiTokens.lastUsedAt, revokedAt: apiTokens.revokedAt })
      .from(apiTokens)
      .orderBy(desc(apiTokens.createdAt));
  });

export const revoke = procedure.mutation
  .name("tokens.revoke")
  .input(v.object({ id: v.number() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    await ctx.db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, input.id));
    ctx.realtime?.invalidate?.(["tokens.list"]);
    return { ok: true };
  });
