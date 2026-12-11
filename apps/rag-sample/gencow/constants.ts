/**
 * gencow/constants.ts — 설정 값. 숫자는 여기에만 둔다.
 * "임시값"은 시작값이고 재 본 값이 아니다. 자기 자료로 재 보고 고친다.
 */

/** 앱 이름. 설정의 조직 이름이 비어 있을 때 화면에 쓴다 */
export const APP_LABEL = "RAG 샘플";

// ── 파일과 추출 ─────────────────────────
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACT_CHARS = 500_000;
export const PDF_MIN_CHARS_PER_PAGE = 20;
export const CHUNK_MAX_TOKENS = 512;
/** 표 하나가 조각 상한의 몇 배까지는 쪼개지 않고 한 조각으로 둔다(표가 중간에서 잘리면 읽기 어렵다). 넘으면 줄 단위로 나눈다 */
export const CHUNK_TABLE_FACTOR = 2;
/**
 * 받는 형식과 그 가운데 플랫폼의 문서 변환(워크플로)으로 보내는 형식. HTML과 바이너리 .doc는 받지 않는다.
 * 바이너리 .hwp도 플랫폼 변환이 읽는다(https://docs.gencow.com/docs/guides/document-conversion#supported-formats).
 * 문서는 모두 플랫폼 변환으로 읽는다. 글 파일(TXT·MD·CSV)은 앱이 직접 읽는다:
 * 변환할 것이 없고, 플랫폼의 글 읽기는 CP949(한글 윈도) 파일의 글자를 깨뜨렸다.
 */
export const SUPPORTED_EXT = ["txt", "md", "markdown", "csv", "pdf", "docx", "xlsx", "pptx", "hwpx", "hwp"] as const;
export const CONVERT_EXT = ["pdf", "docx", "xlsx", "pptx", "hwpx", "hwp"] as const;
export const FILE_NAME_MAX = 200;
/** 색인 트랜잭션에서 조각을 넣는 묶음(지식 검색) */
export const CHUNK_INSERT_BATCH = 100;
/** 작업 한 묶음에서 처리하는 문서 수의 상한(지식 검색) */
export const INGEST_DOCS_PER_BATCH = 50;
/** 안전망이 한 번에 보는 멈춘 자료·정리할 에이전트의 수 */
export const INGEST_SWEEP_BATCH = 50;

// ── 작업 실행기 (지식 검색) ─────────────────────────
export const RUN_BUDGET_MS = 45_000;
export const LEASE_MS = 2 * 60_000;
export const BATCH_CHUNKS = 200;
export const MAX_DOC_ATTEMPTS = 3;
export const MAX_JOB_FAILURES = 5;
export const JOB_BACKOFF_SEC = [30, 120, 600, 1800, 3600];
export const CONVERT_TIMEOUT_MS = 10 * 60_000;
/** 수집 중인 자료가 있는 화면이 다시 읽는 간격(로컬 런타임은 실시간 알림이 되지 않는다). 우리 결정 */
export const POLL_INGEST_MS = 3_000;

// ── 검색과 답변 (지식 검색의 시작값) ─────────────────
export const EMBED_MODEL = "text-embedding-3-small";
export const EMBED_DIM = 1536;
export const SEARCH_CANDIDATES = 40;
export const ANSWER_EVIDENCE = 8;
export const ANSWER_PER_DOC = 3;
export const ANSWER_RERANK = 40;
export const RERANK_DOC_CHARS = 1500;
export const RERANK_TIMEOUT_MS = 8_000;
export const RERANK_RETRY_MS = 1_500;
export const ANSWER_HISTORY_TURNS = 3;
/** 순위 융합(RRF)의 k (지식 검색) */
export const RRF_K = 60;
/** 질문 임베딩 입력과 재순위 질문의 글자 수 상한 (지식 검색) */
export const EMBED_QUERY_CHARS = 2_000;
export const RERANK_QUERY_CHARS = 1_000;
/**
 * 답 하나의 출력 상한. **보이지 않는 추론 토큰도 여기서 나간다.**
 * 답이 중간에 끊기지 않는 쪽을 골랐다. 비용을 줄이려면 낮추고, 실제 사용을 본 뒤 다시 정한다.
 * 6,000은 근거 8조각(입력 약 4,200토큰)을 모두 옮겨 써도 들어가는 길이에 여유를 둔 값이다(재 본 값이 아니다).
 */
export const MAX_OUTPUT_TOKENS = 6_000;
/** 미리보기의 예비 경로(`preview_ask`)는 mutation이라 플랫폼의 30초 제한을 받는다. 그 안에 끝나게 상한과 시간을 낮춘다 */
export const PREVIEW_ASK_MAX_OUTPUT_TOKENS = 1_500;
export const PREVIEW_ASK_TIMEOUT_MS = 22_000;
/**
 * 모델 등급별 추론 강도. 추론이 출력 상한을 써 버리면 답이 짧아지거나 비므로 가장 낮게 둔다.
 * 2026-11-28 dev: `llm/quality`는 `none`을 400으로 거절해 `low`다. `low`를 쓴 경제형·균형형의 한 번에 받기는 긴 답에서 글이 0자였다.
 */
export const REASONING_EFFORT = { economy: "none", balanced: "none", quality: "low" } as const;
/** 생성 한 번의 시간 제한. 긴 답(6,000토큰)이 끝날 시간이다. httpRoute(5분 제한) 안에서 돈다. 2026-11-29 dev에서 약 4,000토큰이 15~22초였다 */
export const COMPLETE_TIMEOUT_MS = 120_000;
export const STREAM_TIMEOUT_MS = 120_000;
/** 앞선 대화 한 글에서 모델에 넘기는 글자 수의 상한(답 하나의 입력 비용 상한. 우리 결정) */
export const HISTORY_CHARS_PER_MESSAGE = 2_000;
/** 진행 중 표시의 만료. 검색(재순위 시간 제한 포함) + STREAM_TIMEOUT_MS + 한 번에 받기 재시도보다 길어야 한다 */
export const BUSY_TTL_MS = STREAM_TIMEOUT_MS + COMPLETE_TIMEOUT_MS + 2 * RERANK_TIMEOUT_MS + 20_000;

// ── 팀과 목록 ────────────────────────────────────
export const LIST_PAGE = 20;
export const TEAM_RATE = { max: 600, windowSec: 60 };
export const TITLE_MAX = 100;
export const ORG_NAME_MAX = 100;
/** 설정 화면 입력의 범위(우리 결정). 보관 기간은 1부터 */
export const DAILY_LIMIT_MAX = 1_000_000;
export const RETENTION_DAYS_MAX = 3_650;

// ── 에이전트 설정 ─────────────────────────────────
export const INSTRUCTIONS_MAX = 30_000;
export const JOB_TEXT_MAX = 500;
export const GUARD_MESSAGE_MAX = 500;

// ── 질문 글자 수 (임시값) ──────────────────────────
export const MAX_MESSAGE_CHARS_DEFAULT = 2_000;
export const MAX_MESSAGE_CHARS_MAX = 4_000;

// ── 에이전트별 저장 한도 (임시값) ───────────────────
/** 관리자가 설정(`settings.agentCharLimit`)에서 정하지 않았을 때의 값 */
export const MAX_AGENT_CHARS = 5_000_000;
/** 관리자가 정할 수 있는 범위. 위쪽은 수집 비용의 상한 구실을 한다 */
export const AGENT_CHAR_LIMIT_MIN = 100_000;
export const AGENT_CHAR_LIMIT_MAX = 20_000_000;
export const MAX_AGENT_SOURCES = 300;

// ── 자료 ────────────────────────────────────────
export const QA_MAX_QUESTIONS = 50;
export const QA_QUESTION_MAX = 1_000;
export const BULK_MAX = 50;

// ── 속도 제한 ────────────────────────────────────
/** 에이전트별 질문 속도 제한의 처음 값과 범위 */
export const IP_RATE_DEFAULT = { limit: 20, windowSec: 240 };
export const IP_RATE_LIMIT_RANGE = { min: 1, max: 200 };
export const IP_RATE_WINDOW_RANGE = { min: 1, max: 3600 };
/** 아래는 IP당 임시값. 방문자 칸이 있는 경로는 같은 값을 방문자에도 따로 건다 */
export const VIEW_RATE = { max: 120, windowSec: 60 };
export const SESSION_RATE = { max: 20, windowSec: 60 };
export const HISTORY_RATE = { max: 60, windowSec: 60 };
export const FEEDBACK_RATE = { max: 30, windowSec: 60 };
/** 원본 파일 받기. 한 번에 파일 하나를 내려 주므로 다른 칸보다 좁다 */
export const FILE_RATE = { max: 20, windowSec: 60 };
/** 토큰이 틀린 chat 요청도 세는 IP 칸. 정상 방문자의 에이전트별 제한과 따로다(우리 결정: 에이전트 설정의 최댓값) */
export const BAD_TOKEN_RATE = { max: 60, windowSec: 60 };
/** 가장 긴 속도 제한 창보다 길게. 그보다 오래된 카운터는 지운다 */
export const RATE_COUNTER_TTL_MS = 2 * 3600_000;

// ── 게스트와 대화 (임시값) ───────────────────────────────
export const VISITOR_TOKEN_TTL_MS = 24 * 3600_000;
export const VISITOR_RESUME_MS = 30 * 24 * 3600_000;
export const IDLE_END_MS = 72 * 3600_000;
export const TURN_KEY_MAX = 64;
export const CONVERSATION_LIST_MAX = 20;
export const HISTORY_PAGE = 50;
/** 공개 경로의 본문 크기 상한: 질문(MAX_MESSAGE_CHARS_MAX자 × JSON 이스케이프 최대 6바이트) + 토큰 등 2KB 여유. 4,000 × 6 + 2,048 = 26,048 → 32KB */
export const PUBLIC_BODY_MAX_BYTES = 32 * 1024;

// ── 대화 기록·분석 ────────────────────────────────
export const SEARCH_RANGE_MAX_DAYS = 366;
export const SEARCH_MIN_CHARS = 2;
export const DAY_TZ = "Asia/Seoul";
export const ANALYTICS_RANGES = [7, 30, 90, 365] as const;

// ── 정리 ────────────────────────────────────────
export const MAINTENANCE_DAILY_MS = 24 * 3600_000;
export const CLEANUP_BATCH = 200;
export const CLEANUP_BUDGET_MS = 20_000;

// ── 웹 자료 ──────────────────────────────────────
/** 사이트 작업 하나가 읽는 쪽 수의 상한(Cloudflare `limit`). 포함·제외 규칙에 걸리는 쪽도 센다 */
export const WEB_MAX_PAGES = 200;
/** 링크를 따라갈 깊이의 상한. 시작 쪽에서 링크를 몇 번까지 따라가는가(비우면 쪽 상한까지) */
export const WEB_DEPTH_MAX = 5;
export const WEB_MIN_TEXT = 200;
/** 웹 자료 하나가 Cloudflare에 동시에 걸어 두는 한 쪽 작업 수(임시값). 사이트 작업도 한 자리를 쓴다 */
export const WEB_INFLIGHT = 3;
/** 다시 읽기에서 줄어든 쪽(실패·사라짐)이 이 수 이상이면 확인을 받는다. 지시서의 "그 전에는 하나라도 실패면 확인"을 따른다 */
export const WEB_SHRINK_CONFIRM = 1;
export const WEB_PAGE_TAB_SIZE = 200;
/** 한 쪽의 새 글이 전의 글보다 이 비율 넘게 줄면 "크게 줄었다"로 보고 확인을 받는다. 임시값: 정해진 값이 아니고 재 보지 않았다 */
export const WEB_SHRINK_TEXT_RATIO = 0.5;
/** 앱이 받아들이는 쪽 하나의 HTML 상한(UTF-8 바이트, 우리 결정) */
export const WEB_MAX_BODY_BYTES = 8_000_000;
export const WEB_URL_MAX = 2_000;
/** 넣을·뺄 경로 규칙의 줄 수와 한 줄의 길이(우리 결정) */
export const WEB_RULES_MAX = 50;
export const WEB_RULE_MAX = 300;
/** 한 쪽에서 가져가는 링크 수(지식 검색. 한 쪽 작업의 링크 저장에만 쓴다) */
export const WEB_LINKS_MAX = 500;
export const WEB_PAGE_TITLE_MAX = 300;
/** 작업 상태를 다시 묻는 간격과 그 범위(우리 결정) */
export const WEB_POLL_MS = 2_000;
export const WEB_POLL_MIN_MS = 1_000;
export const WEB_POLL_MAX_MS = 60_000;
/** Cloudflare의 속도 제한(429)에 `Retry-After`가 없을 때와, 있을 때의 상한(우리 결정) */
export const WEB_LATER_MS = 60_000;
export const WEB_LATER_MAX_MS = 3600_000;
export const WEB_PAGE_ATTEMPTS = 3;
/** Cloudflare API 호출 하나의 시간 제한(우리 결정) */
export const WEB_CALL_TIMEOUT_MS = 15_000;
/** Cloudflare `/crawl`의 결과를 한 번에 받는 쪽 수(우리 결정. 쪽마다 HTML이 크면 응답이 커진다) */
export const WEB_RECORDS_PAGE = 10;
