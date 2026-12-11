/**
 * gencow/uploads.ts — 파일 입력이 필요한 procedure `files.upload`. 형식·크기·한도 검사와 저장은 actions/sources.ts의 uploadFileSource가 한다.
 * 익명으로 열지 않는다. 응답 모양은 actions.run과 같다(예외를 던지지 않는다).
 */
import { v } from "@gencow/core";
import { procedure } from "./runtime";
import { actorFromSession, errorBody, newRequestId, teamRateLimit } from "./actions/runner";
import { uploadFileSource } from "./actions/sources";
import { AppError, logError } from "./lib/errors";

export const fileUpload = procedure.mutation.name("files.upload").input(v.object({ file: v.file(), agentId: v.number(), origin: v.optional(v.string()), uploadKey: v.optional(v.string()) })).handler(async ({ context: ctx, input }) => {
  const requestId = newRequestId();
  try {
    const actor = await actorFromSession(ctx, typeof input.origin === "string" ? input.origin : "");
    await teamRateLimit(ctx, actor);
    const result = await uploadFileSource(ctx, actor, input.agentId, input.file as Blob & { name?: string }, input.uploadKey);
    (ctx as any).realtime?.invalidate?.("actions.read");
    return { ok: true as const, requestId, result };
  } catch (e) {
    if (!(e instanceof AppError)) logError("files.upload", e, requestId);
    return errorBody(e, requestId);
  }
});
export const uploadProcedures = { fileUpload };
