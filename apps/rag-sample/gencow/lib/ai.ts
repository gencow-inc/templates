/**
 * gencow/lib/ai.ts — AI 호출(임베딩, 답변, 재순위). Gencow AI만 쓴다.
 * `createGencowAI()`에 응답 본문을 읽는 fetch 래퍼를 넣지 않는다(스트리밍이 오류 없이 깨진 기록).
 * 시험은 `ctx.ai`에 가짜를 꽂는다. 가짜는 `RAG_FAKE_AI=1`이고 `APP_PUBLIC_URL`이 localhost일 때만 고른다.
 * 오류와 로그에 공급자의 메시지, 질문 원문, 자료 내용을 넣지 않는다.
 */
import { COMPLETE_TIMEOUT_MS, EMBED_MODEL, MAX_OUTPUT_TOKENS, REASONING_EFFORT, STREAM_TIMEOUT_MS } from "../constants";
import { appPublicUrl, env } from "./pure";
import type { ModelTier } from "./config";
import type { Ctx } from "./types";

export type Usage = { inputTokens?: number; outputTokens?: number };
/** 생성이 끝나고 알게 되는 것. `truncated`: 출력 상한에 닿아 끊겼다(끝난 이유 `length`) */
export type Finish = Usage & { truncated?: boolean };
export type CompleteInput = {
  tier: ModelTier; system: string; messages: { role: "user" | "assistant"; content: string }[];
  maxOutputTokens?: number; signal?: AbortSignal;
  /** 한 번에 받기의 시간 제한. 없으면 COMPLETE_TIMEOUT_MS */
  timeoutMs?: number;
  /** 스트림이 끝나면 부른다: 토큰 수와 상한에서 끊겼는지 */
  onFinish?: (f: Finish) => void;
};
export interface AiClient {
  complete(o: CompleteInput): Promise<{ text: string } & Finish>;
  /** 글자를 오는 대로 돌려준다. 실패하면 던진다(도중이어도) */
  stream?(o: CompleteInput): AsyncIterable<string>;
  /** 순서는 입력과 같다 */
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
  /** 후보의 새 순서(입력 색인의 배열). 배포한 앱에서만 동작한다 */
  rerank?(query: string, documents: string[]): Promise<number[]>;
}
export const modelName = (tier: ModelTier) => `llm/${tier}`;
/**
 * 생성 호출의 출력 상한과 추론 강도. **상한은 `maxCompletionTokens`로 보낸다:** AI SDK의 `maxOutputTokens`는 `max_tokens`가 되는데
 * Gencow AI는 이것을 적용하지 않는다(2026-11-28 dev. `max_completion_tokens`만 적용됐다). 둘을 함께 보내지 않는다.
 */
export const generationOptions = (tier: ModelTier, maxOutputTokens: number = MAX_OUTPUT_TOKENS) =>
  ({ providerOptions: { openai: { maxCompletionTokens: maxOutputTokens, reasoningEffort: REASONING_EFFORT[tier] } } });
const usageOf = (u: any): Usage => ({ inputTokens: Number(u?.inputTokens ?? u?.promptTokens) || undefined, outputTokens: Number(u?.outputTokens ?? u?.completionTokens) || undefined });
const timeout = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

/**
 * 생성 한 번. **한 번에 받기도 스트림으로 받아 모은다:** 2026-11-28~29 dev에서 추론을 쓰는 등급(`llm/quality`, 추론 강도 `low`)의
 * 한 번에 받기(`generateText`)는 상한에 닿으면 글을 0자로 돌려줬고, 같은 조건의 스트림은 글을 돌려줬다.
 */
async function* streamOnce(o: CompleteInput, timeoutMs: number): AsyncGenerator<string> {
  const { streamText } = await import("ai");
  const { createGencowAI } = await import("../ai");
  let failed: unknown;
  const r = streamText({ model: createGencowAI().languageModel(modelName(o.tier)), system: o.system, messages: o.messages, ...generationOptions(o.tier, o.maxOutputTokens), maxRetries: 1, abortSignal: timeout(timeoutMs, o.signal), onError: ({ error }: { error: unknown }) => { failed = error; } });
  for await (const d of r.textStream) if (d) yield String(d);
  if (failed) throw failed; // textStream은 오류를 던지지 않고 끝난다
  let finish: Finish = {};
  try { finish = usageOf(await r.usage); } catch { /* 토큰 수가 없어도 답은 유효하다 */ }
  try { finish.truncated = (await r.finishReason) === "length"; } catch { /* 모르면 끊겼다고 하지 않는다 */ }
  o.onFinish?.(finish);
}

export function gencowAi(): AiClient {
  return {
    async complete(o) {
      let text = "", finish: Finish = {};
      for await (const d of streamOnce({ ...o, onFinish: (f) => { finish = f; } }, o.timeoutMs ?? COMPLETE_TIMEOUT_MS)) text += d;
      return { text, ...finish };
    },
    stream: (o) => streamOnce(o, STREAM_TIMEOUT_MS),
    async embed(texts, signal) {
      if (!texts.length) return [];
      const { embedMany } = await import("ai");
      const { createGencowAI } = await import("../ai");
      const r = await embedMany({ model: createGencowAI().embeddingModel(EMBED_MODEL), values: texts, maxRetries: 1, abortSignal: signal });
      return r.embeddings as number[][];
    },
    async rerank(query, documents) {
      const { ai } = await import("../ai");
      const r = await ai.rerank({ query, documents: documents.map((text) => ({ text })), topK: documents.length });
      return r.results.map((x: any) => Number(x.index)).filter((n: number) => Number.isInteger(n));
    },
  };
}

export const fakeAiAllowed = () => env("RAG_FAKE_AI") === "1" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(appPublicUrl());
let fake: AiClient | undefined;
function localFake(): AiClient {
  return fake ??= {
    embed: async (t, s) => (await import("./ai-fake")).fakeAiClient().embed(t, s),
    complete: async (o) => (await import("./ai-fake")).fakeAiClient().complete(o),
    stream: async function* (o) { yield* (await import("./ai-fake")).fakeAiClient().stream!(o); },
  };
}
export const getAi = (ctx: Pick<Ctx, "ai"> | { ai?: AiClient }): AiClient => (ctx as any).ai ?? (fakeAiAllowed() ? localFake() : gencowAi());

/** 오류에서 HTTP 상태를 찾는다(AI SDK의 APICallError, RetryError, 원인 사슬) */
export function errStatus(e: unknown, depth = 0): number | undefined {
  if (!e || typeof e !== "object" || depth > 3) return undefined;
  const x = e as any, s = x.status ?? x.statusCode;
  if (typeof s === "number") return s;
  return errStatus(x.cause, depth + 1) ?? errStatus(x.lastError, depth + 1) ?? (Array.isArray(x.errors) ? x.errors.map((y: unknown) => errStatus(y, depth + 1)).find((n: number | undefined) => n != null) : undefined);
}
export const isCreditError = (e: unknown) => errStatus(e) === 402;
