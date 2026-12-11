/**
 * 답변 SSE의 해석기. 랜딩과 미리보기가 같이 쓴다.
 * 모르는 사건 이름과 필드는 무시하고 계속한다. `done`도 `error`도 없이 끝나면 연결이 끊긴 것이다.
 */
import type { ChatResult } from "./protocol";

export class TransportError extends Error {
  constructor(public code: string, message: string, public retryAfterSec?: number) { super(message); }
}
export const disconnected = () => new TransportError("DISCONNECTED", "연결이 끊겼습니다.");

export type StreamHandlers = {
  meta?: (m: { conversationId: number; turnKey: string; visitorSeq: number }) => void;
  status?: (state: string) => void;
  delta?: (text: string) => void;
};
/** 결과가 없는 끝(`done`에 result가 없거나 모르는 모양)은 null. 화면은 history로 맞춘다 */
export async function readAnswerStream(body: ReadableStream<Uint8Array>, on: StreamHandlers): Promise<ChatResult | null> {
  const reader = body.getReader(), dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const event = /^event: ?(.*)$/m.exec(block)?.[1] ?? "message";
        const raw = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(l.startsWith("data: ") ? 6 : 5)).join("\n");
        if (!raw) continue;
        let data: any;
        try { data = JSON.parse(raw); } catch { continue; }
        if (event === "meta") on.meta?.(data);
        else if (event === "status") on.status?.(String(data.state ?? ""));
        else if (event === "delta") { if (typeof data.text === "string") on.delta?.(data.text); }
        else if (event === "done") return knownResult(data.result);
        else if (event === "error") throw new TransportError(String(data.error?.code ?? "GENERATION_FAILED"), String(data.error?.message ?? "답을 만들지 못했습니다."), data.error?.retryAfterSec);
      }
    }
  } finally { reader.cancel().catch(() => {}); }
  throw disconnected();
}
/** 아는 모양의 결과만 돌려준다 */
export const knownResult = (r: any): ChatResult | null => (r && Number.isInteger(r.conversationId) && typeof r.message?.content === "string" ? r : null);
