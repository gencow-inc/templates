/**
 * gencow/lib/answer/sse.ts — 답변 스트림 응답. 미리보기와 방문자 경로가 같이 쓴다.
 *  - 첫 사건(meta) 전에 끝난 실패는 스트림이 아니라 JSON 본문 `{ok: false, v, error}`과 HTTP 상태로 답한다.
 *  - 스트림은 `done`이나 `error` 하나로 끝난다. 모든 data에 `v`가 있다.
 *  - 읽는 쪽이 끊으면 signal이 꺼진다.
 */
import { PROTOCOL_V, type ErrorPayload, type StreamEvent } from "../../shared/protocol";
import { AppError } from "../errors";
import type { AnswerHooks, AnswerOutcome } from "./pipeline";

export type SseHooks = Required<Pick<AnswerHooks, "meta" | "status" | "delta">>;
export type SseError = { status: number; payload: ErrorPayload & Record<string, unknown> };
export type SseStart = (hooks: SseHooks, signal: AbortSignal) => Promise<AnswerOutcome>;

const SSE_HEADERS = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" };

export const sseErrorResponse = ({ status, payload }: SseError): Response =>
  new Response(JSON.stringify({ ok: false, v: PROTOCOL_V, error: payload }), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export function sseAnswer(request: { signal?: AbortSignal | null } | null | undefined, start: SseStart, mapError: (e: unknown) => SseError): Promise<Response> {
  return new Promise<Response>((resolve) => {
    const enc = new TextEncoder(), stop = new AbortController();
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined, open = false;
    // 스트림을 열기 전의 끊김은 요청의 신호로, 연 뒤에는 스트림의 cancel로 안다
    const source = request?.signal ?? undefined, onAbort = () => stop.abort();
    if (source?.aborted) stop.abort(); else source?.addEventListener("abort", onAbort, { once: true });
    const send = (event: StreamEvent["event"], data: Record<string, unknown>) => {
      if (!open) return;
      try { controller!.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify({ v: PROTOCOL_V, ...data })}\n\n`)); }
      catch { open = false; stop.abort(); }
    };
    const openStream = () => {
      if (controller) return;
      const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; }, cancel() { open = false; stop.abort(); } });
      open = true;
      source?.removeEventListener("abort", onAbort);
      resolve(new Response(body, { headers: SSE_HEADERS }));
    };
    const close = () => { if (!open) return; open = false; try { controller!.close(); } catch { /* 이미 닫혔다 */ } };
    const failed = (e: unknown) => {
      const mapped = mapError(e);
      if (!controller) return resolve(sseErrorResponse(mapped));
      send("error", { error: mapped.payload });
      close();
    };
    const hooks: SseHooks = {
      meta: (m) => { openStream(); send("meta", m); },
      status: (state) => send("status", { state }),
      delta: (text) => send("delta", { text }),
    };
    void (async () => start(hooks, stop.signal))().then((outcome) => {
      // 중단은 보통 읽는 쪽이 이미 끊은 것이다. 아직 열려 있으면 실패로 닫는다
      if (outcome.kind === "stopped") return failed(new AppError("GENERATION_FAILED"));
      openStream();
      send("done", { result: outcome.result });
      close();
    }).catch(failed).catch(() => { close(); if (!controller) resolve(sseErrorResponse({ status: 500, payload: { code: "INTERNAL", message: new AppError("INTERNAL").message } })); });
  });
}
