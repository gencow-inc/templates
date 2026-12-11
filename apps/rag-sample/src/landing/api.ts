/**
 * 랜딩의 통신(`/api/public/*`). 로그인했으면 세션으로, 아니면 게스트 토큰으로 묻는다.
 * 게스트 토큰만 이 브라우저에 저장한다. 질문과 답은 저장하지 않는다(새로 고치면 서버의 기록을 다시 읽는다).
 */
import { authedFetch } from "@/lib/client";
import type { ChatTransport } from "../shared/chat-controller";
import type { Home, PublicEvidence, PublicMessage } from "../shared/protocol";
import { TransportError, disconnected, knownResult, readAnswerStream } from "../shared/sse";

const TOKEN_KEY = "rag-guest", AGENT_KEY = "rag-agent";
// 저장소가 막힌 브라우저에서는 창을 열어 둔 동안만 유지한다
const memory = new Map<string, string>();
const read = (key: string) => { try { return localStorage.getItem(key) ?? memory.get(key); } catch { return memory.get(key); } };
const write = (key: string, value: string) => { memory.set(key, value); try { localStorage.setItem(key, value); } catch { /* 위의 memory를 쓴다 */ } };
export const savedAgent = () => read(AGENT_KEY);
export const saveAgent = (id: string) => write(AGENT_KEY, id);

const send = async (path: string, body: object, init: RequestInit = {}) => {
  try { return await authedFetch(`/api/public/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...init }); }
  catch (e) { if (init.signal?.aborted) throw e; throw disconnected(); }
};
async function unwrap<T>(res: Response): Promise<T> {
  const j: any = await res.json().catch(() => null);
  if (j?.ok === true) return j as T;
  if (j?.ok === false && j.error) throw new TransportError(j.error.code, j.error.message, j.error.retryAfterSec);
  throw disconnected();
}
const post = async <T = unknown>(path: string, body: object): Promise<T> => unwrap<T>(await send(path, body));

export const loadHome = () => post<Home>("home", {});

/** 게스트 토큰. 로그인한 사람에게는 필요 없다. 여러 요청이 함께 와도 한 번만 받는다 */
let opening: Promise<string> | null = null;
const openSession = () => (opening ??= post<{ token: string }>("session", { token: read(TOKEN_KEY) }).then((r) => { write(TOKEN_KEY, r.token); return r.token; }).finally(() => { opening = null; }));
async function asMe<T>(signedIn: boolean, fn: (token?: string) => Promise<T>): Promise<T> {
  if (signedIn) return fn();
  try { return await fn(read(TOKEN_KEY) ?? (await openSession())); }
  catch (e) {
    if (!(e instanceof TransportError) || e.code !== "TOKEN_INVALID") throw e;
    return fn(await openSession());
  }
}

/** 응답 헤더의 파일 이름(filename*=UTF-8''…) */
const nameOf = (res: Response) => {
  const h = res.headers.get("content-disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(h)?.[1], plain = /filename="([^"]*)"/i.exec(h)?.[1];
  try { return star ? decodeURIComponent(star) : plain || "file"; } catch { return plain || "file"; }
};
/** 파일 응답을 브라우저의 내려받기로 넘긴다. 실패하면 JSON 오류다 */
async function saveFile(res: Response) {
  if (!res.ok || (res.headers.get("content-type") ?? "").includes("json")) { await unwrap(res); throw disconnected(); }
  const url = URL.createObjectURL(await res.blob()), a = document.createElement("a");
  a.href = url; a.download = nameOf(res); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 고른 챗봇 하나와의 통신 */
export function landingTransport(agent: string, signedIn: boolean): ChatTransport {
  const call = <T = unknown>(path: string, body: object = {}) => asMe(signedIn, (token) => post<T>(path, { token, agent, ...body }));
  return {
    send: (input, on, signal) => asMe(signedIn, async (token) => {
      const res = await send("chat", { token, agent, ...input, conversationId: input.conversationId ?? undefined }, { signal, headers: { "content-type": "application/json", accept: "text/event-stream" } });
      if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) return readAnswerStream(res.body, on);
      return knownResult((await unwrap<{ result: unknown }>(res)).result);
    }),
    history: () => call<{ conversationId: number | null; messages: PublicMessage[] }>("history"),
    end: async (conversationId) => { await call("conversation/end", { conversationId }); },
    feedback: async (conversationId, seq, value) => { await call("feedback", { conversationId, seq, value }); },
    evidence: async (conversationId, seq) => (await call<{ items: PublicEvidence[] }>("evidence", { conversationId, seq })).items,
    file: (conversationId, seq, no) => asMe(signedIn, async (token) => saveFile(await send("file", { token, agent, conversationId, seq, no }))),
  };
}
