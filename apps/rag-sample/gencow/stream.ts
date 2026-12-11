/**
 * gencow/stream.ts — 미리보기 답변 스트림. 관리자만이다(`allowAnonymous` 없음).
 *  POST /api/preview/stream  { agentId, conversationId?, turnKey, message, continueSeq?, origin? }  → text/event-stream (meta, status, delta, done | error)
 * `preview_ask`와 같은 문을 지난다: 세션 → 역할·상태(요청마다 DB) → 역할 판정과 입력 검증 → 사용자당 속도 제한.
 * 스트림을 열기 전의 실패는 JSON 본문과 HTTP 상태로 답한다. 로그와 오류에 질문과 답의 글을 넣지 않는다.
 */
import { httpRoute } from "./runtime";
import "./actions/all";
import { previewAnswer, type PreviewInput } from "./actions/preview";
import { actorFromSession, gateAction, newRequestId, teamRateLimit } from "./actions/runner";
import { sseAnswer, type SseError } from "./lib/answer/sse";
import { AppError, ERROR_COPY, HTTP_STATUS, logError } from "./lib/errors";

function adminError(e: unknown, requestId: string): SseError {
  if (!(e instanceof AppError)) logError("preview.stream", e, requestId);
  const x = e instanceof AppError ? e : new AppError("INTERNAL");
  const retryAfterSec = x.details?.retryAfterSec;
  return {
    status: HTTP_STATUS[x.code] ?? 400,
    payload: { code: x.code, message: x.message, copy: ERROR_COPY[x.code], requestId, ...(typeof retryAfterSec === "number" ? { retryAfterSec } : {}), ...(x.details ? { details: x.details } : {}) },
  };
}

export function handlePreviewStream({ context: ctx, request }: { context: any; request: any }): Promise<Response> {
  const requestId = newRequestId();
  return sseAnswer(request, async (hooks, signal) => {
    const raw: any = await Promise.resolve().then(() => request.json()).catch(() => { throw new AppError("VALIDATION_FAILED"); });
    const actor = { ...(await actorFromSession(ctx, typeof raw?.origin === "string" ? raw.origin : "")), requestId };
    const input = gateAction(actor, "preview_ask", raw).input as PreviewInput;
    await teamRateLimit(ctx, actor);
    try { return await previewAnswer(ctx, actor, input, { hooks, signal }); }
    finally { ctx.realtime?.invalidate?.("actions.read"); }
  }, (e) => adminError(e, requestId));
}

export const previewStream = httpRoute.post.path("/api/preview/stream").handler(handlePreviewStream);
