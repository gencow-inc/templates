/**
 * gencow/web.ts — 화면용 procedure. 액션을 거치지 않는 데이터 접근은 없다. 익명으로 열린 procedure는 없다.
 *  - actions.read : 읽기 액션
 *  - actions.run  : 모든 액션
 * 파일 올리기는 uploads.ts, 답변 스트림은 stream.ts다.
 */
import { v } from "@gencow/core";
import { procedure } from "./runtime";
import "./actions/all";
import { REGISTRY } from "./actions/lib";
import { AppError } from "./lib/errors";
import { actorFromSession, errorBody, newRequestId, runAction, teamRateLimit } from "./actions/runner";

const str = (s?: string) => (typeof s === "string" ? s : "");
const args = v.object({ name: v.string(), input: v.optional(v.any()), origin: v.optional(v.string()) });

export const read = procedure.query.name("actions.read").input(args).handler(async ({ context: ctx, input }) => {
  const requestId = newRequestId();
  try {
    const def = REGISTRY[input.name];
    if (!def || def.kind !== "read") throw new AppError("NOT_FOUND");
    const actor = await actorFromSession(ctx, str(input.origin));
    const r = await runAction(ctx, actor, input.name, input.input ?? {});
    return { ok: true as const, requestId: r.requestId, result: r.result };
  } catch (e) { return errorBody(e, requestId); }
});

export const run = procedure.mutation.name("actions.run").input(args).handler(async ({ context: ctx, input }) => {
  const requestId = newRequestId();
  try {
    const actor = await actorFromSession(ctx, str(input.origin));
    await teamRateLimit(ctx, actor);
    const r = await runAction(ctx, actor, input.name, input.input ?? {});
    return { ok: true as const, requestId: r.requestId, result: r.result };
  } catch (e) { return errorBody(e, requestId); }
});
