/**
 * gencow/lib/errors.ts — 오류 코드와 문구. 문구의 모양: 무엇이 / 왜 / 어떻게.
 * "없음"과 "권한 없음"을 방문자에게 구분해 알리지 않는다. 문구에 비밀값, 자료 본문, 질문 원문, 내부 경로를 넣지 않는다.
 */
import { MAX_FILE_BYTES } from "../constants";

export type ErrorCopy = { what: string; why: string; next: string };
export const SUPPORTED_FORMATS_TEXT = "텍스트(.txt), Markdown(.md), CSV, PDF(글자가 있는 것), DOCX, XLSX, PPTX, HWPX, HWP";

const copy = (what: string, why: string, next: string): ErrorCopy => ({ what, why, next });

export const ERROR_COPY = {
  AUTH_REQUIRED: copy("로그인이 필요합니다.", "로그인 정보가 없거나 만료됐습니다.", "다시 로그인하세요."),
  ACCOUNT_REMOVED: copy("이 계정은 쓸 수 없습니다.", "관리자가 이 계정을 제거했습니다.", "관리자에게 문의하세요."),
  GUEST_DISABLED: copy("로그인한 뒤 질문할 수 있습니다.", "게스트 검색이 꺼져 있습니다.", "로그인하거나 가입하세요."),
  PERMISSION_DENIED: copy("이 일을 할 권한이 없습니다.", "관리자만 할 수 있는 일입니다.", "관리자에게 요청하세요."),
  LAST_ADMIN: copy("마지막 관리자는 바꿀 수 없습니다.", "관리자가 한 명 이상 있어야 합니다.", "먼저 다른 사용자를 관리자로 바꾸세요."),
  CONFIRM_MISMATCH: copy("확인 입력이 맞지 않습니다.", "입력한 이름이 에이전트 이름과 다릅니다.", "에이전트 이름을 그대로 입력하세요."),
  CONFLICT: copy("다른 변경과 겹쳤습니다.", "그 사이에 상태가 바뀌었거나 이미 있습니다.", "새로 고친 뒤 다시 시도하세요."),
  STALE_DRAFT: copy("다른 사람이 설정을 먼저 바꿨습니다.", "화면의 설정이 오래된 것입니다.", "다시 읽거나 지금 내용으로 덮어쓰세요."),
  PUBLISH_BLOCKED: copy("아직 게시할 수 없습니다.", "게시에 필요한 것이 빠졌습니다.", "표시된 항목을 채운 뒤 다시 게시하세요."),
  FILE_TOO_LARGE: copy("파일이 너무 큽니다.", `파일 하나는 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB까지입니다.`, "파일을 나누거나 줄여서 다시 올리세요."),
  FILE_TYPE_UNSUPPORTED: copy("지원하지 않는 형식입니다.", `지원하는 형식: ${SUPPORTED_FORMATS_TEXT}. 바이너리 .doc는 받지 않습니다.`, "PDF, DOCX, HWPX로 바꿔서 다시 올리세요."),
  FILE_EMPTY: copy("빈 파일입니다.", "파일에 내용이 없습니다.", "내용이 있는 파일을 올리세요."),
  QUOTA_EXCEEDED: copy("이 에이전트의 자료 한도를 넘습니다.", "에이전트마다 읽은 글자 수와 자료 수에 상한이 있습니다.", "쓰지 않는 자료를 지운 뒤 다시 시도하세요."),
  SOURCE_BUSY: copy("읽기가 끝난 뒤에 할 수 있습니다.", "이 자료를 읽는 중입니다.", "잠시 뒤 다시 시도하세요. 끄기와 삭제는 지금도 됩니다."),
  EXPORT_UNSUPPORTED: copy("이 자료는 내보낼 수 없습니다.", "웹 자료는 내보내기를 지원하지 않습니다.", "파일, 글, Q&A 자료를 내보내세요."),
  WEB_DISABLED: copy("웹페이지 자료를 쓸 수 없습니다.", "이 설치에는 웹 읽기가 켜져 있지 않습니다.", "설치한 관리자에게 문의하세요."),
  URL_NOT_ALLOWED: copy("읽을 수 없는 주소입니다.", "허용하지 않는 주소입니다.", "공개된 http 또는 https 주소를 입력하세요."),
  LIMIT_NOT_SET: copy("앱 전체 하루 답변 한도가 정해지지 않았습니다.", "한도가 없으면 AI를 부르지 않습니다.", "관리자가 사용량 화면에서 하루 한도를 정해야 합니다."),
  LIMIT_REACHED: copy("오늘의 답변 한도에 닿았습니다.", "하루 답변 한도를 모두 썼습니다.", "내일 다시 시도하거나 관리자가 한도를 늘려야 합니다."),
  AI_CREDIT_EXHAUSTED: copy("AI 크레딧이 없어 답변을 만들 수 없습니다.", "AI 사용 한도에 도달했습니다.", "관리자가 크레딧을 추가해야 답변이 다시 됩니다."),
  AI_UNAVAILABLE: copy("지금은 답변을 만들 수 없습니다.", "AI 호출이 실패했습니다.", "잠시 뒤 다시 시도하세요."),
  MESSAGE_TOO_LONG: copy("글이 너무 깁니다.", "한 번에 보낼 수 있는 글자 수를 넘었습니다.", "짧게 나눠 보내세요."),
  BUSY: copy("앞의 답을 만드는 중입니다.", "한 번에 하나씩 답합니다.", "잠시 뒤 다시 시도하세요."),
  RATE_LIMITED: copy("요청이 너무 잦습니다.", "짧은 시간에 요청이 많이 왔습니다.", "잠시 뒤 다시 시도하세요."),
  TOKEN_INVALID: copy("접속 정보가 만료됐습니다.", "게스트 접속 정보를 다시 받아야 합니다.", "창을 새로 열어 주세요."),
  BLOCKED: copy("지금은 쓸 수 없습니다.", "요청을 처리할 수 없습니다.", "잠시 뒤 다시 시도하세요."),
  AGENT_UNAVAILABLE: copy("지금은 쓸 수 없습니다.", "채팅을 사용할 수 없습니다.", "잠시 뒤 다시 시도하세요."),
  CONVERSATION_ENDED: copy("끝난 대화입니다.", "이 대화는 이어 쓸 수 없습니다.", "새 대화를 시작하세요."),
  GENERATION_FAILED: copy("답을 만들지 못했습니다.", "처리 중 문제가 생겼습니다.", "다시 시도해 주세요."),
  CONTINUE_UNAVAILABLE: copy("이어서 보여 드릴 수 없습니다.", "이 답의 근거 자료가 바뀌었거나 지워졌습니다.", "궁금한 부분을 다시 물어봐 주세요."),
  VALIDATION_FAILED: copy("입력이 올바르지 않습니다.", "필수 항목이 빠졌거나 형식이 맞지 않습니다.", "표시된 항목을 고친 뒤 다시 시도하세요."),
  NOT_FOUND: copy("찾을 수 없습니다.", "없는 항목입니다.", "주소를 확인하거나 목록을 새로 고치세요."),
  INTERNAL: copy("처리 중 오류가 났습니다.", "서버에서 예상하지 못한 문제가 생겼습니다.", "잠시 뒤 다시 시도하세요. 계속되면 요청 번호를 관리자에게 알려 주세요."),
} satisfies Record<string, ErrorCopy>;

export type ErrorCode = keyof typeof ERROR_COPY;

/** 공개 경로의 HTTP 상태. 미리보기의 stream 경로도 같은 값을 쓴다 */
export const HTTP_STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400, MESSAGE_TOO_LONG: 400, TOKEN_INVALID: 401, AUTH_REQUIRED: 401, GUEST_DISABLED: 401,
  BLOCKED: 403, ACCOUNT_REMOVED: 403, PERMISSION_DENIED: 403,
  AGENT_UNAVAILABLE: 404, NOT_FOUND: 404, CONVERSATION_ENDED: 409, BUSY: 409, CONFLICT: 409, CONTINUE_UNAVAILABLE: 409,
  RATE_LIMITED: 429, LIMIT_REACHED: 429, LIMIT_NOT_SET: 429, AI_CREDIT_EXHAUSTED: 429,
  GENERATION_FAILED: 502, AI_UNAVAILABLE: 502, INTERNAL: 500,
};

export class AppError extends Error {
  constructor(public code: ErrorCode, message?: string, public details?: Record<string, unknown>) { super(message ?? ERROR_COPY[code].what); }
}
export const notFound = () => new AppError("NOT_FOUND");
export const invalid = (message: string, details?: Record<string, unknown>) => new AppError("VALIDATION_FAILED", message, details);
export const errorBody = (e: unknown, requestId?: string) => {
  if (e instanceof AppError) return { ok: false as const, error: { code: e.code, message: e.message, copy: ERROR_COPY[e.code], details: e.details }, requestId };
  return { ok: false as const, error: { code: "INTERNAL" as ErrorCode, message: ERROR_COPY.INTERNAL.what, copy: ERROR_COPY.INTERNAL }, requestId };
};
/** 서버 로그: 오류 종류만 남긴다. RAG_DEBUG_ERRORS=1일 때만 원문(값이 들 수 있다) */
export function logError(scope: string, e: unknown, requestId = "") {
  console.error(`[${scope}]`, (e as Error)?.name ?? "Error", requestId);
  if ((globalThis as any).process?.env?.RAG_DEBUG_ERRORS === "1") console.error(e);
}
