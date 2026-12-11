/**
 * gencow/schema.ts — 표, 색인, 행 단위 정책.
 * 한 앱 = 한 조직이라 조직 열이 없다. 사용자는 인증 표(user)의 id(text)로 가리키고 외래 키를 두지 않는다.
 * 스키마·색인·정책은 마이그레이션으로만 바꾼다.
 */
import { sql } from "drizzle-orm";
import { boolean, customType, index, integer, pgTable, serial, text, timestamp, uniqueIndex, vector } from "drizzle-orm/pg-core";
import { ADMIN, SIGNED_IN, adminTable, appendOnly } from "./lib/rls";
import { EMBED_DIM, IP_RATE_DEFAULT, MAX_MESSAGE_CHARS_DEFAULT } from "./constants";

const ts = (n: string) => timestamp(n).defaultNow().$defaultFn(() => new Date()).notNull();
const tsn = (n: string) => timestamp(n);
const textArr = (n: string) => text(n).array().notNull().default(sql`'{}'::text[]`);
const tsvector = customType<{ data: string }>({ dataType() { return "tsvector"; } });
/** 예전에 JSON 문자열로 저장된 값(아래 `jsonb`의 까닭)도 객체로 푼다 */
export function unwrapJson(value: unknown): unknown {
  let out = value;
  for (let i = 0; i < 2 && typeof out === "string"; i++) { try { out = JSON.parse(out); } catch { break; } }
  return out;
}
/**
 * jsonb 열. drizzle의 `jsonb`로 객체를 넘기면 플랫폼(Bun SQL)에서는 JSON **문자열**로 한 번 더 싸여 저장된다
 * (2026-11-29 dev 앱에서 확인: 웹 자료의 설정이 SQL의 `||`로 합쳐지며 깨졌다. 로컬 PGlite에서는 일어나지 않는다).
 * 그래서 글자로 넘기고 SQL에서 `::text::jsonb`로 바꾼다. 앱의 읽기는 예전처럼 객체를 받는다.
 */
const jsonb = customType<{ data: any; driverData: unknown }>({
  dataType() { return "jsonb"; },
  toDriver(value) { return sql`${JSON.stringify(value)}::text::jsonb` as any; },
  fromDriver(value) { return unwrapJson(value); },
});

// ── 설정과 기록 ────────────────────────────────────────
/** 한 행(id = 1) */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey(),
  orgName: text("org_name").notNull().default(""),
  /** 게스트 검색. 끄면 로그인한 사람만 랜딩에서 질문할 수 있다 */
  guestEnabled: boolean("guest_enabled").notNull().default(true),
  /** 앱 전체 하루 답변 한도. 비어 있으면 AI를 부르지 않는다 */
  dailyAnswerLimit: integer("daily_answer_limit"),
  retentionDays: integer("retention_days"),
  /** credit이면 AI 크레딧 부족 알림 */
  aiPausedReason: text("ai_paused_reason"),
  maintenanceDailyAt: tsn("maintenance_daily_at"),
  /** 에이전트당 읽은 글자 수 상한. 비어 있으면 MAX_AGENT_CHARS */
  agentCharLimit: integer("agent_char_limit"),
  updatedAt: ts("updated_at"),
}, (t) => [...adminTable(t)]);

export const rateCounters = pgTable("rate_counters", {
  key: text("key").primaryKey(),
  windowStart: timestamp("window_start").notNull(),
  count: integer("count").notNull().default(0),
}, (t) => [index("rate_counters_window").on(t.windowStart)]);

export const auditEvents = pgTable("audit_events", {
  id: serial("id").primaryKey(),
  actorType: text("actor_type").notNull(),
  actorId: text("actor_id"),
  actorLabel: text("actor_label").notNull().default(""),
  agentId: integer("agent_id"),
  type: text("type").notNull(),
  targetId: text("target_id"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  at: ts("at"),
}, (t) => [index("audit_events_at").on(t.at), ...appendOnly(t, ADMIN, SIGNED_IN)]);

// ── 에이전트 ──────────────────────────────────────────
export const agents = pgTable("agents", {
  id: serial("id").primaryKey(),
  /** 추측할 수 없는 공개 ID */
  publicId: text("public_id").notNull().unique(),
  name: text("name").notNull(),
  groupName: text("group_name"),
  /** draft | live | paused */
  status: text("status").notNull().default("draft"),
  draftConfig: jsonb("draft_config").$type<Record<string, any>>().notNull(),
  publishedConfig: jsonb("published_config").$type<Record<string, any>>(),
  publishedAt: tsn("published_at"),
  publishedBy: text("published_by"),
  /** 초안을 저장할 때마다 1 증가(동시 편집) */
  draftRev: integer("draft_rev").notNull().default(1),
  createdBy: text("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  /** 지우면 이 행은 이름만 남긴다(사용량 화면) */
  deletedAt: tsn("deleted_at"),
}, (t) => [...adminTable(t)]);

const agentRef = () => integer("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" });

export const agentGuardrails = pgTable("agent_guardrails", {
  agentId: integer("agent_id").primaryKey().references(() => agents.id, { onDelete: "cascade" }),
  ipLimit: integer("ip_limit").notNull().default(IP_RATE_DEFAULT.limit),
  ipWindowSec: integer("ip_window_sec").notNull().default(IP_RATE_DEFAULT.windowSec),
  dailyAnswerLimit: integer("daily_answer_limit"),
  maxMessageChars: integer("max_message_chars").notNull().default(MAX_MESSAGE_CHARS_DEFAULT),
  /** 하루 한도에 걸렸을 때의 방문자 문구 */
  limitMessage: text("limit_message").notNull().default(""),
  /** 속도 제한에 걸렸을 때의 방문자 문구 */
  rateMessage: text("rate_message").notNull().default(""),
  updatedAt: ts("updated_at"),
}, (t) => [...adminTable(t)]);

export const blocks = pgTable("blocks", {
  id: serial("id").primaryKey(),
  agentId: agentRef(),
  /** visitor | user | ip(해시) */
  kind: text("kind").notNull(),
  value: text("value").notNull(),
  createdBy: text("created_by"),
  createdAt: ts("created_at"),
}, (t) => [uniqueIndex("blocks_uniq").on(t.agentId, t.kind, t.value), ...adminTable(t)]);

// ── 자료와 색인 ───────────────────────────────────────
export const sources = pgTable("sources", {
  id: serial("id").primaryKey(),
  agentId: agentRef(),
  /** file | text | qa | web */
  type: text("type").notNull(),
  title: text("title").notNull(),
  /** web: 시작 주소와 수집 옵션. text/qa: 편집 값. file: 파일 이름과 크기 */
  config: jsonb("config").$type<Record<string, any>>().notNull().default({}),
  /** queued | processing | review | ready | partial | failed */
  status: text("status").notNull().default("queued"),
  enabled: boolean("enabled").notNull().default(true),
  /** 문서 글자 수의 합 */
  charCount: integer("char_count").notNull().default(0),
  error: text("error"),
  lastSyncedAt: tsn("last_synced_at"),
  createdBy: text("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
}, (t) => [index("sources_agent").on(t.agentId, t.updatedAt), ...adminTable(t)]);

export const documents = pgTable("documents", {
  id: serial("id").primaryKey(),
  sourceId: integer("source_id").notNull().references(() => sources.id, { onDelete: "cascade" }),
  agentId: agentRef(),
  title: text("title").notNull(),
  url: text("url"),
  /** 올린 파일의 저장소 id(id는 비공개). 방문자에게는 답이 인용한 근거의 원본만 `/api/public/file`로 내려 준다 */
  storageKey: text("storage_key"),
  mimeType: text("mime_type"),
  /** 읽은 글. 색인이 이 글에서 조각을 만든다 */
  content: text("content"),
  /** 마지막으로 색인한 내용의 해시(같으면 다시 임베딩하지 않는다) */
  contentHash: text("content_hash"),
  /** pending(색인 대기) | converting | ready | failed | skipped(색인하지 않음) */
  status: text("status").notNull().default("pending"),
  enabled: boolean("enabled").notNull().default(true),
  /** 정규화한 질문(Q&A 우선 근거) */
  qaKeys: textArr("qa_keys"),
  /** 웹 쪽의 상태: ok | partial | no_text | 크롤링 까닭 | excluded */
  fetchState: text("fetch_state"),
  /** 색인한 글자 수 */
  charCount: integer("char_count").notNull().default(0),
  fetchMeta: jsonb("fetch_meta").$type<Record<string, any>>(),
  attempts: integer("attempts").notNull().default(0),
  errorCode: text("error_code"),
  /** 변환 워크플로가 결과를 쓸 때 맞아야 하는 값 */
  convertToken: text("convert_token"),
  convertStartedAt: tsn("convert_started_at"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
}, (t) => [index("documents_source").on(t.sourceId), index("documents_agent").on(t.agentId, t.enabled), index("documents_qa_keys").using("gin", t.qaKeys), ...adminTable(t)]);

export const chunks = pgTable("chunks", {
  id: serial("id").primaryKey(),
  documentId: integer("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  /** 검색 질의가 이 열로 에이전트를 건다 */
  agentId: agentRef(),
  ordinal: integer("ordinal").notNull(),
  sectionRef: jsonb("section_ref").$type<{ path: string[]; start: number; end: number }>().notNull(),
  text: text("text").notNull(),
  /** 두 글자 토큰의 tsvector. 제목에 무게 A */
  tsv: tsvector("tsv").notNull(),
  embedding: vector("embedding", { dimensions: EMBED_DIM }).notNull(),
}, (t) => [
  uniqueIndex("chunks_doc_ordinal").on(t.documentId, t.ordinal),
  index("chunks_agent").on(t.agentId),
  index("chunks_tsv_gin").using("gin", t.tsv),
  index("chunks_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ...adminTable(t),
]);

export const ingestJobs = pgTable("ingest_jobs", {
  id: serial("id").primaryKey(),
  agentId: agentRef(),
  sourceId: integer("source_id"),
  /** ingest | web_discover | web_resync | agent_cleanup | conversation_cleanup */
  kind: text("kind").notNull(),
  /** 끝나지 않은 같은 일은 하나만(부분 유일 색인) */
  dedupe: text("dedupe").notNull(),
  args: jsonb("args").$type<Record<string, any>>().notNull().default({}),
  /** queued | running | done | failed */
  state: text("state").notNull().default("queued"),
  cursor: jsonb("cursor").$type<Record<string, any>>().notNull().default({}),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: tsn("lease_expires_at"),
  runs: integer("runs").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  lastError: text("last_error"),
  nextRunAt: ts("next_run_at"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  finishedAt: tsn("finished_at"),
}, (t) => [
  uniqueIndex("ingest_jobs_open").on(t.dedupe).where(sql`state in ('queued','running')`),
  index("ingest_jobs_due").on(t.state, t.nextRunAt),
  ...adminTable(t),
]);

// ── 방문자와 대화 ──────────────────────────────
/** 로그인하지 않은 사람(게스트). 브라우저마다 하나이고 모든 에이전트에서 같다. 서명한 토큰으로 알아본다 */
export const visitors = pgTable("visitors", {
  id: serial("id").primaryKey(),
  tokenVersion: integer("token_version").notNull().default(1),
  firstSeenAt: ts("first_seen_at"),
  lastSeenAt: ts("last_seen_at"),
  busyUntil: tsn("busy_until"),
  busyTurnKey: text("busy_turn_key"),
}, (t) => [index("visitors_seen").on(t.lastSeenAt), ...adminTable(t)]);

export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  agentId: agentRef(),
  visitorId: integer("visitor_id").references(() => visitors.id, { onDelete: "set null" }),
  /** 로그인한 사람(user.id). 미리보기 대화면 관리자 */
  userId: text("user_id"),
  /** chat(랜딩) | preview(플레이그라운드) */
  channel: text("channel").notNull(),
  /** ongoing | ended */
  state: text("state").notNull().default("ongoing"),
  endedAt: tsn("ended_at"),
  /** idle | visitor */
  endReason: text("end_reason"),
  title: text("title").notNull().default(""),
  lastSeq: integer("last_seq").notNull().default(0),
  ipHash: text("ip_hash"),
  busyUntil: tsn("busy_until"),
  startedAt: ts("started_at"),
  lastMessageAt: ts("last_message_at"),
}, (t) => [
  index("conversations_agent").on(t.agentId, t.lastMessageAt),
  index("conversations_visitor").on(t.visitorId, t.lastMessageAt),
  index("conversations_user").on(t.userId, t.lastMessageAt),
  ...adminTable(t),
]);

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  agentId: agentRef(),
  /** visitor(질문한 사람) | assistant */
  role: text("role").notNull(),
  seq: integer("seq").notNull(),
  content: text("content").notNull().default(""),
  /** answered | no_basis | limited | error | stopped (방문자 글은 비움) */
  state: text("state"),
  evidence: jsonb("evidence").$type<EvidenceRef[]>(),
  noCitation: boolean("no_citation").notNull().default(false),
  /** 출력 상한에 닿아 중간에서 끊긴 답. 화면이 알린다 */
  truncated: boolean("truncated").notNull().default(false),
  /** "이어서 보기"로 덧붙인 횟수와 마지막 요청의 turnKey(같은 요청을 두 번 붙이지 않는다) */
  continuations: integer("continuations").notNull().default(0),
  continuedTurnKey: text("continued_turn_key"),
  /** 검색한 조각 수 */
  retrieved: integer("retrieved"),
  feedback: text("feedback"),
  modelTier: text("model_tier"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  revisedSourceId: integer("revised_source_id"),
  turnKey: text("turn_key"),
  errorCode: text("error_code"),
  createdAt: ts("created_at"),
}, (t) => [
  uniqueIndex("messages_conv_seq").on(t.conversationId, t.seq),
  uniqueIndex("messages_conv_turn").on(t.conversationId, t.turnKey).where(sql`role = 'visitor' and turn_key is not null`),
  index("messages_agent_created").on(t.agentId, t.createdAt),
  ...adminTable(t),
]);

export type EvidenceRef = { documentId: number; chunkId: number; no: number; cited: boolean; title: string; url?: string };

// ── 사용량 ─────────────────────────────────
/** `agentId = 0`은 앱 전체 합계(외래 키를 걸지 않는다) */
export const usageDaily = pgTable("usage_daily", {
  id: serial("id").primaryKey(),
  agentId: integer("agent_id").notNull(),
  date: text("date").notNull(),
  answers: integer("answers").notNull().default(0),
  noBasis: integer("no_basis").notNull().default(0),
  limited: integer("limited").notNull().default(0),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
}, (t) => [uniqueIndex("usage_daily_uniq").on(t.agentId, t.date), ...adminTable(t)]);
