/**
 * 대화 화면의 상태. 랜딩과 플레이그라운드의 미리보기가 같이 쓴다. 통신은 밖에서 받는 ChatTransport가 한다.
 * 브라우저에 저장하지 않는다(게스트 토큰의 저장은 src/landing/api.ts가 한다).
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChatResult, PublicEvidence, PublicMessage } from "./protocol";
import { TransportError, type StreamHandlers } from "./sse";

export type SendInput = { conversationId: number | null; turnKey: string; message: string; /** "이어서 보기": 끊긴 답의 순번 */ continueSeq?: number };
export interface ChatTransport {
  /** 멈추기는 signal. 결과를 알 수 없는 끝(모르는 모양)은 null */
  send(input: SendInput, on: StreamHandlers, signal: AbortSignal): Promise<ChatResult | null>;
  /** 이어 가던 대화. 없으면 번호가 null */
  history(): Promise<{ conversationId: number | null; messages: PublicMessage[] }>;
  /** "새 대화": 서버의 지금 대화를 끝낸다 */
  end(conversationId: number): Promise<void>;
  feedback?(conversationId: number, seq: number, value: "up" | "down" | null): Promise<void>;
  /** "근거 보기": 이 답이 인용한 조각의 글 */
  evidence?(conversationId: number, seq: number): Promise<PublicEvidence[]>;
  /** 인용한 근거의 원본 파일을 내려받는다 */
  file?(conversationId: number, seq: number, no: number): Promise<void>;
}

export type UiMessage = PublicMessage & { key: string; failed?: boolean; /** 서버에 없는 글 */ local?: boolean };
export type Pending = { turnKey: string; stage: string; text: string; /** 이어 쓰는 중이면 그 답의 순번 */ continueSeq?: number };
export type ChatError = { code: string; message: string; retry?: { text: string; turnKey: string } };
export type ChatState = {
  conversationId: number | null;
  messages: UiMessage[];
  pending: Pending | null;
  error: ChatError | null;
  info: string | null;
  /** 끝난 답을 화면 낭독기에 한 번 알린다 */
  announce: string;
  draft: string;
  loading: boolean;
  setDraft(v: string): void;
  load(): Promise<void>;
  send(text: string, retryKey?: string): Promise<void>;
  /** 길이 상한에서 끊긴 답을 이어서 받아 같은 답에 덧붙인다 */
  continueAnswer(seq: number): Promise<void>;
  stop(): void;
  /** "새 대화" */
  restart(): void;
  feedback(seq: number, value: "up" | "down" | null): Promise<void>;
};

export const newTurnKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "t_" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};
const fromServer = (m: PublicMessage): UiMessage => ({ ...m, key: `s${m.seq}` });
const asError = (e: unknown) => (e instanceof TransportError ? e : new TransportError("DISCONNECTED", "연결이 끊겼습니다."));
/** 같은 질문을 같은 turnKey로 다시 보내도 되는 실패(서버가 두 번 세지 않는다) */
const RETRYABLE = new Set(["DISCONNECTED", "GENERATION_FAILED", "AI_UNAVAILABLE", "INTERNAL", "BUSY"]);

export function createChatStore(transport: () => ChatTransport, o: { onAnswered?: () => void } = {}): StoreApi<ChatState> {
  let abort: AbortController | null = null;
  let generation = 0; // 새 대화·불러오기 뒤에 늦게 온 결과를 버린다
  /** "새 대화"가 서버에 닿은 뒤에 보낸다. 먼저 보내면 새로 만든 대화가 끝난다 */
  let ending: Promise<unknown> = Promise.resolve();
  return createStore<ChatState>()((set, get) => {
    const run = async (text: string, turnKey: string, replaced: boolean): Promise<void> => {
      const mine = generation, current = () => mine === generation;
      abort = new AbortController();
      const signal = abort.signal, localKey = `l${turnKey}`;
      set((s) => ({
        error: null, pending: { turnKey, stage: "searching", text: "" },
        messages: [...s.messages.filter((m) => m.key !== localKey && !m.local), { key: localKey, seq: -1, role: "visitor", content: text, at: new Date().toISOString() }],
      }));
      try {
        await ending;
        if (signal.aborted) throw new DOMException("aborted", "AbortError");
        const result = await transport().send({ conversationId: get().conversationId, turnKey, message: text }, {
          meta: (m) => { if (current()) set((s) => ({ conversationId: m.conversationId, messages: s.messages.map((x) => (x.key === localKey ? { ...x, seq: m.visitorSeq } : x)) })); },
          status: (stage) => { if (current()) set((s) => (s.pending ? { pending: { ...s.pending, stage } } : {})); },
          delta: (d) => { if (current()) set((s) => (s.pending ? { pending: { ...s.pending, stage: "writing", text: s.pending.text + d } } : {})); },
        }, signal);
        if (!current()) return;
        if (!result) { await get().load(); return; }
        set((s) => ({
          conversationId: result.conversationId, pending: null, announce: result.message.content,
          messages: [...s.messages.filter((x) => x.key !== `s${result.message.seq}`), fromServer(result.message)],
        }));
        o.onAnswered?.();
      } catch (e) {
        if (!current()) return;
        if (signal.aborted) {
          // 멈추기: 서버는 받던 글을 저장하지 않는다. 화면에는 "멈춘 답"으로 남긴다
          set((s) => ({ pending: null, messages: [...s.messages, { key: `stop${turnKey}`, seq: -1, role: "assistant", content: s.pending?.text ?? "", state: "stopped", at: new Date().toISOString(), local: true }] }));
          return;
        }
        const err = asError(e);
        if ((err.code === "CONVERSATION_ENDED" || err.code === "NOT_FOUND") && !replaced) {
          generation++;
          set({ conversationId: null, messages: [], pending: null, info: "새 대화로 이어졌습니다." });
          return run(text, newTurnKey(), true);
        }
        const keep = RETRYABLE.has(err.code);
        set((s) => ({
          pending: null, draft: s.draft || (keep ? "" : text),
          messages: keep ? s.messages.map((x) => (x.key === localKey ? { ...x, failed: true, local: true } : x)) : s.messages.filter((x) => x.key !== localKey),
          error: { code: err.code, message: err.message, retry: keep ? { text, turnKey } : undefined },
        }));
      } finally { if (current()) abort = null; }
    };
    return {
      conversationId: null, messages: [], pending: null, error: null, info: null, announce: "", draft: "", loading: false,
      setDraft: (draft) => set({ draft }),
      async load() {
        const mine = ++generation;
        abort?.abort(); abort = null;
        set({ loading: true, pending: null, error: null });
        try {
          const h = await transport().history();
          if (mine === generation) set({ conversationId: h.conversationId, messages: h.messages.map(fromServer), loading: false });
        } catch (e) {
          const err = asError(e);
          if (mine === generation) set({ loading: false, error: { code: err.code, message: err.message } });
        }
      },
      async send(text, retryKey) {
        const t = text.trim();
        if (!t || get().pending) return;
        if (!retryKey) set({ draft: "", info: null });
        await run(t, retryKey ?? newTurnKey(), false);
      },
      async continueAnswer(seq) {
        const conversationId = get().conversationId;
        if (!conversationId || get().pending) return;
        const mine = generation, current = () => mine === generation, turnKey = newTurnKey();
        abort = new AbortController();
        const signal = abort.signal;
        set({ error: null, info: null, pending: { turnKey, stage: "writing", text: "", continueSeq: seq } });
        try {
          const result = await transport().send({ conversationId, turnKey, message: "", continueSeq: seq }, {
            delta: (d) => { if (current()) set((s) => (s.pending ? { pending: { ...s.pending, text: s.pending.text + d } } : {})); },
          }, signal);
          if (!current()) return;
          if (!result) { await get().load(); return; }
          set((s) => ({ pending: null, announce: result.message.content, messages: s.messages.map((m) => (m.key === `s${result.message.seq}` ? fromServer(result.message) : m)) }));
          o.onAnswered?.();
        } catch (e) {
          if (!current()) return;
          // 멈추거나 실패하면 서버는 덧붙이지 않는다. 받던 글은 버리고 끊긴 답은 그대로 둔다
          const err = asError(e);
          set({ pending: null, error: signal.aborted ? null : { code: err.code, message: err.message } });
        } finally { if (current()) abort = null; }
      },
      stop() { abort?.abort(); },
      restart() {
        const id = get().conversationId;
        generation++; abort?.abort(); abort = null;
        set({ conversationId: null, messages: [], pending: null, error: null, info: null, announce: "", loading: false });
        // 끝내지 못해도 화면은 새 대화다. 서버의 대화는 오래 쉬면 저절로 끝난다
        if (id) ending = transport().end(id).catch(() => {});
      },
      async feedback(seq, value) {
        const id = get().conversationId, before = get().messages;
        if (!id) return;
        set({ messages: before.map((m) => (m.seq === seq && m.role === "assistant" ? { ...m, feedback: value } : m)) });
        try { await transport().feedback?.(id, seq, value); } catch { set({ messages: before }); }
      },
    };
  });
}
