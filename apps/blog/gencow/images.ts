import { v } from "@gencow/core";
import { requireOwner } from "./posts";
import { procedure } from "./runtime";

const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** 운영자만 이미지를 올린다. 글에 넣을 영구 주소를 위해 public으로 저장한다. */
export const upload = procedure.mutation
  .name("images.upload")
  .input(v.object({ file: v.file() }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const file = input.file;
    if (!ALLOWED.has(file.type)) throw new Error("PNG, JPG, GIF, WebP, AVIF 이미지만 올릴 수 있습니다.");
    if (file.size > MAX_BYTES) throw new Error("이미지는 8MB 이하만 올릴 수 있습니다.");
    const storageId = await ctx.storage.store(file, { visibility: "public" });
    return { url: ctx.storage.getPublicUrl(storageId) as string };
  });
