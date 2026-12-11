/**
 * gencow/lib/data/types.ts — 저장소 인터페이스와 확인한 에이전트 번호.
 * 답변 모듈과 수집 모듈은 이 모양만 받는다. 로그인 세션, ctx, 채널 코드에 기대지 않는다.
 */
import type { EvidenceRef } from "../../schema";
import type { AnswerState } from "../../shared/protocol";

declare const verified: unique symbol;
/**
 * 서버가 확인한 에이전트 번호. 요청 본문의 숫자를 그대로 넣지 못한다. 만드는 곳은 셋뿐이다:
 * 게시한 에이전트의 공개 ID 조회(lib/data/public.ts), 작업 행 읽기(lib/data/system.ts), `can()` 뒤의 관리자 액션(lib/data/team.ts의 `teamAgent`).
 */
export type VerifiedAgentId = number & { readonly [verified]: true };
/** 위 확인 함수 안에서만 부른다(test/boundary.test.ts) */
export const asVerified = (id: number) => id as VerifiedAgentId;

/** `chat`: 랜딩에서 게스트와 로그인한 사람이 나눈 대화. `preview`: 관리자의 플레이그라운드 */
export type Channel = "chat" | "preview";
/** 대화의 주인. 게스트(서명한 토큰의 visitors 행)이거나 로그인한 사람이다 */
export type Owner = { visitorId: number } | { userId: string; channel: Channel };
export const channelOf = (o: Owner): Channel => ("visitorId" in o ? "chat" : o.channel);

// ── 검색 ──────────────────────────────────────────
export type ChunkHit = { chunkId: number; documentId: number; sourceType: string; title: string; url: string | null; section: string[]; text: string };
export interface SearchStore {
  /** 두 글자 토큰의 키워드 검색. 순위 순 */
  keyword(agentId: VerifiedAgentId, terms: string[], limit: number): Promise<number[]>;
  semantic(agentId: VerifiedAgentId, embedding: number[], limit: number): Promise<number[]>;
  /** 질문 키가 같은 켜진 Q&A의 첫 조각 */
  findExactQa(agentId: VerifiedAgentId, key: string): Promise<number | null>;
  /** 주어진 순서로. 다른 에이전트의 번호와 꺼진 문서는 빠진다 */
  loadChunks(agentId: VerifiedAgentId, ids: number[]): Promise<ChunkHit[]>;
}

// ── 대화 ──────────────────────────────────────────
export type ConversationRow = {
  id: number; agentId: number; visitorId: number | null; userId: string | null; channel: string; state: string;
  lastSeq: number; lastMessageAt: Date; startedAt: Date; title: string;
};
export type MessageRow = {
  id: number; conversationId: number; role: string; seq: number; content: string; state: string | null;
  evidence: EvidenceRef[] | null; noCitation: boolean; truncated: boolean; continuations?: number; continuedTurnKey?: string | null; feedback: string | null; turnKey: string | null; createdAt: Date; errorCode: string | null;
};
export type Turn = { conversation: ConversationRow; visitor: MessageRow; answer: MessageRow | null };
export type NewConversation = { owner: Owner; title: string; ipHash?: string | null };
export type AssistantInput = {
  /** 이 답이 응답하는 방문자 글의 순번. 같은 글의 앞선 실패·중단 답이 있으면 그 행을 고친다 */
  replyToSeq: number;
  content: string; state: AnswerState; evidence?: EvidenceRef[]; noCitation?: boolean; truncated?: boolean; retrieved?: number;
  modelTier?: string; inputTokens?: number; outputTokens?: number; errorCode?: string;
};
export type Continuation = {
  /** 읽을 때의 덧붙인 횟수 */
  expect: number; text: string; evidence: EvidenceRef[]; noCitation: boolean; truncated: boolean;
  inputTokens?: number; outputTokens?: number; turnKey: string;
};
export interface ConversationStore {
  /** 이 사람의 대화. 남의 것과 없는 것은 null */
  find(agentId: VerifiedAgentId, owner: Owner, conversationId: number): Promise<ConversationRow | null>;
  /** 같은 turnKey의 글과 그 답(대화 번호를 모를 때도 찾는다) */
  findTurn(agentId: VerifiedAgentId, owner: Owner, turnKey: string): Promise<Turn | null>;
  create(agentId: VerifiedAgentId, input: NewConversation): Promise<ConversationRow>;
  /** 앞선 글. 답이 있는 턴만, 최근 `turns`개 */
  loadHistory(agentId: VerifiedAgentId, conversationId: number, turns: number, beforeSeq: number): Promise<{ role: "user" | "assistant"; content: string }[]>;
  appendVisitorMessage(agentId: VerifiedAgentId, conversationId: number, m: { content: string; turnKey: string }): Promise<MessageRow>;
  appendAssistantMessage(agentId: VerifiedAgentId, conversationId: number, m: AssistantInput): Promise<MessageRow>;
  /** "이어서 보기"의 대상: 이 대화의 그 순번 AI 답과, 그 답이 응답한 방문자 질문 */
  continueTarget(agentId: VerifiedAgentId, conversationId: number, seq: number): Promise<{ answer: MessageRow; question: string } | null>;
  /** 끊긴 답 뒤에 글을 덧붙인다. 그 사이 다른 요청이 덧붙였으면(덧붙인 횟수가 다르면) null */
  appendContinuation(agentId: VerifiedAgentId, conversationId: number, messageId: number, c: Continuation): Promise<MessageRow | null>;
  /** 72시간 무반응·방문자 종료 */
  end(agentId: VerifiedAgentId, conversationId: number, reason: "idle" | "visitor"): Promise<void>;
}

// ── 한도 ──────────────────────────────────────────
export type Limits = { app: number | null; agent: number | null; /** 방문자 답은 에이전트 한도도 있어야 한다 */ requireAgent: boolean };
export type ReserveResult = { ok: true } | { ok: false; reason: "app_limit_not_set" | "agent_limit_not_set" | "app_limit" | "agent_limit" };
export interface QuotaStore {
  /** AI를 부르기 전에 확인과 증가를 한 트랜잭션에서 한다. 실패하면 아무것도 늘지 않는다 */
  reserveAnswer(agentId: VerifiedAgentId, limits: Limits): Promise<ReserveResult>;
  recordUsage(agentId: VerifiedAgentId, u: { noBasis?: boolean; inputTokens?: number; outputTokens?: number }): Promise<void>;
  recordLimited(agentId: VerifiedAgentId): Promise<void>;
  /** 진행 중 1건. 사람(게스트나 로그인한 사람)마다 건다. 미리보기와 랜딩은 따로다 */
  acquireBusy(owner: Owner, turnKey: string): Promise<boolean>;
  releaseBusy(owner: Owner, turnKey: string): Promise<void>;
  /** 402를 남기고, 다음 성공에서 지운다 */
  setAiPaused(reason: "credit" | null): Promise<void>;
}

export type AnswerStores = { search: SearchStore; conversations: ConversationStore; quota: QuotaStore };
