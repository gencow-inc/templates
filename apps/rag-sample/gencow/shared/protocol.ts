/**
 * 서버와 화면이 함께 읽는 유일한 모양 정의. 화면은 `src/shared/protocol.ts`로 읽는다. 의존성이 없어야 한다.
 * 호환 규칙: 받는 쪽은 모르는 사건 이름과 모르는 필드를 무시한다.
 */
export const PROTOCOL_V = 1;

// ── 글 ───────────────────────────────────────────
export type AnswerState = "answered" | "no_basis" | "limited" | "error" | "stopped";
export type PublicSource = { no: number; title: string; url?: string };
export type PublicMessage = {
  seq: number;
  role: "visitor" | "assistant";
  content: string;
  state?: AnswerState;
  feedback?: "up" | "down" | null;
  sources?: PublicSource[];
  /** 답이 길이 상한에서 끊겼다. 끊긴 답에만 있다 */
  truncated?: true;
  at: string;
};

/** "근거 보기": 답에 인용한 조각만. `file`이 true면 원본 파일을 받을 수 있다 */
export type PublicEvidence = { no: number; title: string; section: string; text: string | null; url?: string; file: boolean };

// ── 랜딩 ──────────────────────────────────────────
/** 랜딩에서 고르는 챗봇 하나. 게시한 에이전트만 나온다. 지시문과 모델은 넣지 않는다 */
export type HomeAgent = { id: string; name: string; maxMessageChars: number };
export type Home = {
  orgName: string;
  /** 게스트 검색이 켜져 있는가 */
  guestEnabled: boolean;
  /** 로그인한 사람. 없으면 게스트 */
  user: { name: string; email: string; isAdmin: boolean } | null;
  agents: HomeAgent[];
};

// ── 답 결과와 SSE 사건 ───────────────────────────────
export type ChatResult = { conversationId: number; message: PublicMessage };
export type ErrorPayload = { code: string; message: string; retryAfterSec?: number };
export type StreamEvent =
  /** "이어서 보기"(chat 본문의 `continueSeq`)에서는 `visitorSeq`가 이어 쓰는 AI 답의 순번이다 */
  | { event: "meta"; data: { v: number; conversationId: number; turnKey: string; visitorSeq: number } }
  | { event: "status"; data: { v: number; state: "searching" | "writing" | (string & {}) } }
  | { event: "delta"; data: { v: number; text: string } }
  | { event: "done"; data: { v: number; result: ChatResult } }
  | { event: "error"; data: { v: number; error: ErrorPayload } };

export type PublicOk<T> = { ok: true; v: number } & T;
export type PublicFail = { ok: false; v: number; error: ErrorPayload };
