/**
 * gencow/lib/answer/pipeline.ts — 답변 한 번의 처리.
 * 미리보기와 랜딩이 같은 함수를 쓴다. 로그인 세션, ctx, 채널 코드에 기대지 않는다. 저장·검색·한도는 밖에서 넣는다.
 * 앞에서 실패하면 뒤를 하지 않는다. AI를 부르는 것은 마지막이다.
 * 로그에 질문, 답, 자료 본문을 남기지 않는다.
 */
import { ANSWER_HISTORY_TURNS, EMBED_QUERY_CHARS, IDLE_END_MS, TURN_KEY_MAX } from "../../constants";
import type { ChatResult, PublicMessage } from "../../shared/protocol";
import { isCreditError, type AiClient, type Finish, type Usage } from "../ai";
import { NO_ANSWER_MESSAGE, type AgentConfig } from "../config";
import { AppError, invalid, logError, notFound } from "../errors";
import { charLength, cleanText, isBlank } from "../pure";
import { retrieve } from "../search";
import type { AnswerStores, AssistantInput, ChunkHit, ConversationRow, Limits, MessageRow, Owner, Turn, VerifiedAgentId } from "../data/types";
import { applyCitations, citedSources, dropCutCitation, evidenceRefs, keepCitations } from "./citations";
import { noBasisFilter } from "./nobasis";
import { continueMessages, promptMessages, systemPrompt, type Turn as HistoryTurn } from "./prompt";

export type AnswerHooks = {
  /** 관문 9: 다시 보낸 요청 확인 뒤, 진행 중 표시 전에 부른다. 거절하면 AppError("RATE_LIMITED")를 던진다 */
  rateLimit?(): Promise<void>;
  /** 접수됐다. 한도까지 지난 뒤에만 부른다(저장한 결과를 돌려줄 때도 부른다) */
  meta?(m: { conversationId: number; turnKey: string; visitorSeq: number }): void;
  status?(s: "searching" | "writing"): void;
  /** 없으면 한 번에 받는다 */
  delta?(text: string): void;
};
export type AnswerInput = {
  agentId: VerifiedAgentId; config: AgentConfig; owner: Owner;
  conversationId?: number; turnKey: string; message: string;
  ipHash?: string | null;
  limits: Limits; maxMessageChars: number;
  stores: AnswerStores; ai: AiClient; signal?: AbortSignal;
  /** 생성의 상한과 시간 제한을 이 호출만 바꾼다(미리보기의 예비 경로) */
  generation?: { maxOutputTokens?: number; timeoutMs?: number };
  hooks?: AnswerHooks;
  /** 72시간 판정의 지금 시각(시험) */
  now?: () => number;
};
export type AnswerOutcome = { kind: "done"; result: ChatResult; replay: boolean } | { kind: "stopped"; conversationId: number };

/** 저장한 글 → 화면에 보이는 글. 허용한 필드만 옮긴다(근거 본문, 모델, 토큰 수, 내부 번호는 넣지 않는다) */
export function publicMessage(m: MessageRow): PublicMessage {
  const role = m.role === "visitor" ? ("visitor" as const) : ("assistant" as const);
  const base: PublicMessage = { seq: m.seq, role, content: m.content, at: new Date(m.createdAt).toISOString() };
  if (role === "visitor") return base;
  const sources = m.state === "answered" && !m.noCitation ? citedSources(m.evidence) : [];
  return { ...base, state: (m.state ?? "answered") as PublicMessage["state"], feedback: (m.feedback ?? null) as PublicMessage["feedback"], ...(sources.length ? { sources } : {}), ...(m.truncated ? { truncated: true as const } : {}) };
}
const done = (conversationId: number, m: MessageRow, replay: boolean): AnswerOutcome => ({ kind: "done", replay, result: { conversationId, message: publicMessage(m) } });
const finished = (t: Turn | null): t is Turn & { answer: MessageRow } => !!t?.answer && (t.answer.state === "answered" || t.answer.state === "no_basis");

// ── 관문 ───────────────────────────────────────
/** 글자 수. 저장할 모양의 질문을 돌려준다 */
function gate(input: AnswerInput): string {
  if (!input.turnKey || input.turnKey.length > TURN_KEY_MAX) throw invalid("요청 식별자가 올바르지 않습니다.");
  const question = cleanText(String(input.message ?? "")).trim();
  if (isBlank(question)) throw invalid("질문을 입력하세요.");
  if (charLength(question) > input.maxMessageChars) throw new AppError("MESSAGE_TOO_LONG", undefined, { max: input.maxMessageChars });
  return question;
}

// ── 대화 찾기 ──────────────────────────────────
const isIdle = (c: ConversationRow, now: number) => now - new Date(c.lastMessageAt).getTime() > IDLE_END_MS;
async function resolveConversation(input: AnswerInput): Promise<ConversationRow | null> {
  if (input.conversationId === undefined || input.conversationId === null) return null;
  const { agentId, owner, stores } = input;
  const c = await stores.conversations.find(agentId, owner, input.conversationId);
  if (!c) throw notFound();
  if (c.state === "ongoing" && isIdle(c, (input.now ?? Date.now)())) { await stores.conversations.end(agentId, c.id, "idle"); throw new AppError("CONVERSATION_ENDED"); }
  if (c.state === "ended") throw new AppError("CONVERSATION_ENDED");
  return c;
}

// ── 한도 ───────────────────────────────────────
async function reserveQuota(input: AnswerInput): Promise<void> {
  const r = await input.stores.quota.reserveAnswer(input.agentId, input.limits);
  if (r.ok) return;
  if (r.reason === "app_limit_not_set") throw new AppError("LIMIT_NOT_SET");
  await input.stores.quota.recordLimited(input.agentId);
  throw new AppError("LIMIT_REACHED");
}

// ── 대화와 방문자 글 ────────────────────────────────
type Opened = { conversation: ConversationRow; visitor: MessageRow };
/** 같은 turnKey의 답이 실패·중단으로 끝났거나 없으면 그 대화와 방문자 글을 다시 쓴다 */
function retryOf(input: AnswerInput, conversation: ConversationRow | null, turn: Turn | null): Opened | null {
  if (!turn) return null;
  const same = conversation ? turn.conversation.id === conversation.id : turn.conversation.state === "ongoing" && !isIdle(turn.conversation, (input.now ?? Date.now)());
  return same ? { conversation: turn.conversation, visitor: turn.visitor } : null;
}
/** 대화는 한도를 확보한 뒤에만 만든다(빈 대화가 남지 않는다) */
async function openTurn(input: AnswerInput, conversation: ConversationRow | null, question: string): Promise<Opened> {
  const { agentId, owner, stores, turnKey } = input;
  const c = conversation ?? (await stores.conversations.create(agentId, { owner, title: question, ipHash: input.ipHash }));
  const visitor = await stores.conversations.appendVisitorMessage(agentId, c.id, { content: question, turnKey });
  return { conversation: c, visitor };
}

// ── 지식 ───────────────────────────────────────
async function gatherKnowledge(input: AnswerInput, question: string, history: HistoryTurn[]) {
  // 후속 질문은 앞 질문을 임베딩 입력에만 덧붙인다. 근거는 매번 새로 찾는다
  const prev = [...history].reverse().find((h) => h.role === "user")?.content;
  const room = EMBED_QUERY_CHARS - question.length - 1;
  return retrieve({ search: input.stores.search, ai: input.ai, agentId: input.agentId, question, embedText: prev && room > 0 ? `${prev.slice(0, room)}\n${question}` : question, signal: input.signal });
}

// ── 생성 ───────────────────────────────────────
export type Generated =
  | ({ kind: "answered"; text: string; truncated: boolean } & Usage)
  | ({ kind: "no_basis" } & Usage)
  | { kind: "stopped" }
  | { kind: "error"; error: unknown };

async function generate(input: AnswerInput, config: AgentConfig, messages: HistoryTurn[]): Promise<Generated> {
  const { ai, signal } = input, onDelta = input.hooks?.delta;
  // 근거 없음 표시가 오면 이 신호로 모델 호출을 멈춘다. 밖의 멈추기도 여기로 이어진다
  const stop = new AbortController();
  const call = { ...input.generation, tier: config.model, system: systemPrompt(config), messages, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal };
  const finish = (filter: ReturnType<typeof noBasisFilter>, { truncated = false, inputTokens, outputTokens }: Finish): Generated => {
    if (signal?.aborted) return { kind: "stopped" };
    const r = filter.end(), usage = { inputTokens, outputTokens };
    return r.noBasis ? { kind: "no_basis", ...usage } : { kind: "answered", text: truncated ? dropCutCitation(r.text) : r.text, truncated, ...usage };
  };
  const whole = async () => {
    const r = await ai.complete(call), filter = noBasisFilter(signal?.aborted ? undefined : onDelta);
    filter.push(r.text);
    return finish(filter, r);
  };
  try {
    if (!ai.stream || !onDelta) return await whole();
    const filter = noBasisFilter(onDelta), ended: Finish = {};
    try {
      for await (const d of ai.stream({ ...call, onFinish: (f) => Object.assign(ended, f) })) {
        if (signal?.aborted) break;
        if (filter.push(d)) { stop.abort(); break; }
      }
    } catch (e) {
      // 첫 조각을 내보내기 전의 실패는 한 번에 받기로 한 번 더 한다. 크레딧 부족과 멈추기는 다시 하지 않는다
      if (filter.emitted || signal?.aborted || isCreditError(e)) throw e;
      console.warn("[answer] stream_failed_retry_complete");
      return await whole();
    }
    return finish(filter, ended);
  } catch (error) { return signal?.aborted ? { kind: "stopped" } : { kind: "error", error }; }
}

// ── 마무리 ────────────────────────────────────
/** 사용량과 알림 기록의 실패가 저장한 답을 실패로 바꾸지 않는다 */
async function bestEffort(fn: () => Promise<unknown>) { try { await fn(); } catch (e) { logError("answer:record", e); } }

async function finalize(input: AnswerInput, config: AgentConfig, opened: Opened, evidence: ChunkHit[], g: Generated): Promise<AnswerOutcome> {
  const { agentId, stores } = input, conversationId = opened.conversation.id;
  const save = (a: Omit<AssistantInput, "replyToSeq" | "modelTier" | "retrieved">) =>
    stores.conversations.appendAssistantMessage(agentId, conversationId, { replyToSeq: opened.visitor.seq, modelTier: config.model, retrieved: evidence.length, ...a });
  const fail = async (error: unknown, errorCode: string) => {
    const credit = isCreditError(error);
    if (credit) await bestEffort(() => stores.quota.setAiPaused("credit"));
    await bestEffort(() => save({ content: "", state: "error", errorCode: credit ? "credit" : errorCode, evidence: evidenceRefs(evidence, []) }));
    console.warn("[answer] failed", credit ? "credit" : errorCode);
    return new AppError(credit ? "AI_CREDIT_EXHAUSTED" : "GENERATION_FAILED", undefined, { conversationId });
  };
  if (g.kind === "stopped") {
    // 받던 글은 저장하지 않고 빈 중단 행만 남긴다. 한도는 되돌리지 않는다
    await save({ content: "", state: "stopped" });
    return { kind: "stopped", conversationId };
  }
  if (g.kind === "error") throw await fail(g.error, "generation");
  const tokens = { inputTokens: g.inputTokens, outputTokens: g.outputTokens };
  const cited = g.kind === "answered" ? applyCitations(g.text, evidence) : null;
  if (cited && !cited.content) {
    await bestEffort(() => stores.quota.recordUsage(agentId, tokens));
    throw await fail(null, "empty");
  }
  const row = cited
    ? await save({ content: cited.content, state: "answered", evidence: cited.evidence, noCitation: cited.noCitation, truncated: g.kind === "answered" && g.truncated, ...tokens })
    : await save({ content: NO_ANSWER_MESSAGE, state: "no_basis", evidence: evidenceRefs(evidence, []), ...tokens });
  await bestEffort(() => stores.quota.recordUsage(agentId, { noBasis: !cited, ...tokens }));
  // 모델을 부르지 않은 근거 없음은 AI 호출의 성공이 아니다
  if (evidence.length) await bestEffort(() => stores.quota.setAiPaused(null));
  return done(conversationId, row, false);
}

/** 한도를 지난 뒤의 단계: 지식 → 생성 → 마무리 */
async function answerTurn(input: AnswerInput, config: AgentConfig, opened: Opened, question: string): Promise<AnswerOutcome> {
  const { agentId, stores, signal, hooks } = input;
  let evidence: ChunkHit[] = [], g: Generated;
  try {
    const history = await stores.conversations.loadHistory(agentId, opened.conversation.id, ANSWER_HISTORY_TURNS, opened.visitor.seq);
    if (signal?.aborted) g = { kind: "stopped" };
    else {
      hooks?.status?.("searching");
      const found = await gatherKnowledge(input, question, history);
      evidence = found.evidence;
      if (signal?.aborted) g = { kind: "stopped" };
      // 근거가 없으면 모델을 부르지 않는다. 임베딩이 실패한 채 아무것도 찾지 못했으면 "자료에 없다"고 말할 수 없어 실패로 끝낸다
      else if (!evidence.length) g = found.embedError === undefined ? { kind: "no_basis" } : { kind: "error", error: found.embedError };
      else { hooks?.status?.("writing"); g = await generate(input, config, promptMessages(question, evidence, history)); }
    }
  } catch (error) { g = signal?.aborted ? { kind: "stopped" } : { kind: "error", error }; }
  try { return await finalize(input, config, opened, evidence, g); }
  catch (e) {
    if (e instanceof AppError) throw e;
    logError("answer:finalize", e);
    throw new AppError("GENERATION_FAILED", undefined, { conversationId: opened.conversation.id });
  }
}

export async function runAnswer(input: AnswerInput): Promise<AnswerOutcome> {
  const { agentId, owner, turnKey, stores, hooks } = input;
  const question = gate(input);
  let conversation = await resolveConversation(input);
  /** 같은 turnKey의 답이 이미 끝났으면 저장한 결과를 돌려준다(다시 세지 않는다) */
  const replay = (t: Turn & { answer: MessageRow }) => {
    hooks?.meta?.({ conversationId: t.conversation.id, turnKey, visitorSeq: t.visitor.seq });
    return done(t.conversation.id, t.answer, true);
  };
  const early = await stores.conversations.findTurn(agentId, owner, turnKey);
  if (finished(early)) return replay(early);
  await hooks?.rateLimit?.();
  if (!(await stores.quota.acquireBusy(owner, turnKey))) throw new AppError("BUSY");
  try {
    // 진행 중 표시를 잡는 사이에 앞 요청이 끝났을 수 있어 다시 읽는다
    conversation = await resolveConversation(input);
    const turn = await stores.conversations.findTurn(agentId, owner, turnKey);
    if (finished(turn)) return replay(turn);
    await reserveQuota(input);
    const again = retryOf(input, conversation, turn);
    const opened = again ?? (await openTurn(input, conversation, question));
    hooks?.meta?.({ conversationId: opened.conversation.id, turnKey, visitorSeq: opened.visitor.seq });
    return await answerTurn(input, input.config, opened, again ? again.visitor.content : question);
  } finally {
    try { await stores.quota.releaseBusy(owner, turnKey); } catch (e) { logError("answer:release", e); } // 남으면 만료로 풀린다
  }
}

// ── 이어서 보기 ──────────────────────────────────
/** 끊긴 답의 끝에서 모델에 주는 글자 수 */
const CONTINUE_TAIL_CHARS = 1_500;

/**
 * "이어서 보기": 길이 상한에서 끊긴 AI 답(`continueSeq`)의 근거를 같은 번호로 다시 주고 끊긴 곳부터 이어 써서 같은 답에 덧붙인다.
 * 답 하나로 센다(하루 한도, 속도 제한, 진행 중 1건). 다시 검색하지 않는다. 멈추거나 실패하면 덧붙이지 않는다.
 * 같은 turnKey로 다시 오거나 이미 끊기지 않은 답이면 지금의 답을 돌려준다(다시 세지 않는다).
 */
export async function runContinue(input: AnswerInput & { continueSeq: number }): Promise<AnswerOutcome> {
  const { agentId, owner, turnKey, stores, hooks, config } = input;
  const conversations = stores.conversations;
  if (!turnKey || turnKey.length > TURN_KEY_MAX) throw invalid("요청 식별자가 올바르지 않습니다.");
  const conversation = await resolveConversation(input);
  if (!conversation) throw invalid("conversationId");
  const load = async () => {
    const t = await conversations.continueTarget(agentId, conversation.id, input.continueSeq);
    if (!t || t.answer.state !== "answered") throw notFound();
    return t;
  };
  const settled = (t: { answer: MessageRow }) => !t.answer.truncated || t.answer.continuedTurnKey === turnKey;
  const replay = (t: { answer: MessageRow }) => {
    hooks?.meta?.({ conversationId: conversation.id, turnKey, visitorSeq: t.answer.seq });
    return done(conversation.id, t.answer, true);
  };
  let target = await load();
  if (settled(target)) return replay(target);
  await hooks?.rateLimit?.();
  if (!(await stores.quota.acquireBusy(owner, turnKey))) throw new AppError("BUSY");
  try {
    target = await load();
    if (settled(target)) return replay(target);
    const refs = [...(target.answer.evidence ?? [])].sort((a, b) => a.no - b.no);
    const found = new Map((await stores.search.loadChunks(agentId, refs.map((r) => r.chunkId))).map((c) => [c.chunkId, c] as const));
    const items = refs.flatMap((r) => { const chunk = found.get(r.chunkId); return chunk ? [{ no: r.no, chunk }] : []; });
    // 근거가 모두 지워졌거나 꺼졌으면 한도를 세기 전에 멈춘다
    if (!items.length) throw new AppError("CONTINUE_UNAVAILABLE");
    await reserveQuota(input);
    hooks?.meta?.({ conversationId: conversation.id, turnKey, visitorSeq: target.answer.seq });
    hooks?.status?.("writing");
    const g = await generate(input, config, continueMessages(target.question, items, target.answer.content.slice(-CONTINUE_TAIL_CHARS)));
    if (g.kind === "stopped") return { kind: "stopped", conversationId: conversation.id };
    if (g.kind === "error") {
      const credit = isCreditError(g.error);
      if (credit) await bestEffort(() => stores.quota.setAiPaused("credit"));
      console.warn("[answer] continue_failed", credit ? "credit" : "generation");
      throw new AppError(credit ? "AI_CREDIT_EXHAUSTED" : "GENERATION_FAILED", undefined, { conversationId: conversation.id });
    }
    const tokens = { inputTokens: g.inputTokens, outputTokens: g.outputTokens };
    await bestEffort(() => stores.quota.recordUsage(agentId, tokens));
    // 근거 없음 표시는 "더 쓸 것이 없다"로 본다: 덧붙이지 않고 끊김을 끈다
    const raw = g.kind === "answered" ? g.text : "", truncated = g.kind === "answered" && g.truncated;
    if (!raw.trim() && truncated) throw new AppError("GENERATION_FAILED", undefined, { conversationId: conversation.id });
    const cited = keepCitations(raw, new Set(items.map((i) => i.no)));
    const before = target.answer.content;
    const joint = before && cited.text && /[.!?。)\]]$/.test(before) && /^[^\s.,!?)\]]/.test(cited.text) ? " " : "";
    const used = new Set(cited.used);
    const evidence = refs.map((r) => (used.has(r.no) ? { ...r, cited: true } : r));
    const row = await conversations.appendContinuation(agentId, conversation.id, target.answer.id, {
      expect: target.answer.continuations ?? 0, text: joint + cited.text, evidence, noCitation: !evidence.some((e) => e.cited), truncated, ...tokens, turnKey,
    });
    if (!row) throw new AppError("BUSY");
    await bestEffort(() => stores.quota.setAiPaused(null));
    return done(conversation.id, row, false);
  } finally {
    try { await stores.quota.releaseBusy(owner, turnKey); } catch (e) { logError("answer:release", e); }
  }
}

