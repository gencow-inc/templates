/**
 * 미리보기의 통신. 로그인 세션으로 POST /api/preview/stream을 부르고, 스트림도 JSON도 받지 못하면
 * 같은 turnKey로 preview_ask를 부른다(서버가 두 번 세지 않는다). 보내기 전에 저장 중인 설정이 끝나기를 기다린다.
 */
import type { StoreApi } from "zustand/vanilla";
import { authedFetch } from "@/lib/client";
import { createChatStore, type ChatState, type ChatTransport } from "../shared/chat-controller";
import { TransportError, disconnected, knownResult, readAnswerStream } from "../shared/sse";
import type { PublicMessage } from "../shared/protocol";
import { ActionFailure, bump, origin } from "./lib/hooks";
import { flushDraft } from "./lib/autosave";
import { usePreviewStore } from "./stores/previewStore";

type Run = <T = any>(name: string, input?: Record<string, unknown>) => Promise<T>;
type Env = { act: Run; call: Run };
let env: Env | null = null;
/** 액션을 부르는 함수는 React 훅에서 온다. 미리보기 화면이 넣어 준다 */
export const setPreviewEnv = (e: Env) => { env = e; };
const need = () => { if (!env) throw disconnected(); return env; };

export type PreviewHistory = { conversationId: number | null; messages: (PublicMessage & { messageId: number })[] };

function asTransport(e: unknown): TransportError {
  if (e instanceof TransportError) return e;
  return e instanceof ActionFailure ? new TransportError(e.err.code, e.err.message, e.err.details?.retryAfterSec) : disconnected();
}

const previewTransport = (agentId: number): ChatTransport => ({
  async send(input, on, signal) {
    if (!(await flushDraft())) throw new TransportError("SAVE_FAILED", "설정을 저장하지 못해 보내지 않았습니다. 위의 저장 상태를 확인하세요.");
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    const body = { agentId, conversationId: input.conversationId ?? undefined, turnKey: input.turnKey, message: input.message, continueSeq: input.continueSeq };
    let res: Response;
    try { res = await authedFetch("/api/preview/stream", { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ ...body, origin }), signal }); }
    catch (e) { if (signal.aborted) throw e; throw disconnected(); }
    if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) return readAnswerStream(res.body, on);
    const j: any = await res.json().catch(() => null);
    if (j?.ok === false && j.error?.code) throw new TransportError(j.error.code, j.error.message, j.error.retryAfterSec);
    try { return knownResult(await need().act("preview_ask", body)); } catch (e) { throw asTransport(e); }
  },
  async history() {
    try {
      const h = await need().call<PreviewHistory>("preview_history", { agentId });
      return { conversationId: h.conversationId, messages: h.messages.filter((m) => !(m.role === "assistant" && m.state === "error")) };
    } catch (e) { throw asTransport(e); }
  },
  async end() { await need().act("preview_new", { agentId }); },
});

/** 에이전트마다 하나인 미리보기 대화 */
export function previewChat(agentId: number): StoreApi<ChatState> {
  const chats = usePreviewStore.getState().chats;
  let store = chats.get(agentId);
  if (!store) { const transport = previewTransport(agentId); store = createChatStore(() => transport, { onAnswered: bump }); chats.set(agentId, store); }
  return store;
}
