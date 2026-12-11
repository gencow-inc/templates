/**
 * gencow/lib/agent-status.ts — 에이전트의 종합 학습 상태. 켜진 자료로 한 곳에서 계산한다.
 * 게시 조건은 이 값이 아니라 "검색할 조각이 하나 이상"이다.
 */
export type SourceSummary = { status: string; enabled: boolean };
export type AgentSourceStatus = "training" | "untrained" | "failed" | "trained";

export function agentSourceStatus(sources: SourceSummary[]): AgentSourceStatus {
  const on = sources.filter((s) => s.enabled);
  const has = (...states: string[]) => on.some((s) => states.includes(s.status));
  if (has("queued", "processing")) return "training";
  if (!on.length || (!has("failed", "partial", "ready") && has("review"))) return "untrained";
  if (has("failed", "partial")) return "failed";
  return "trained";
}
/** "일부 실패"와 "실패"는 검색할 조각이 있는지로 나눈다 */
export function agentSourceLabel(status: AgentSourceStatus, hasChunks: boolean): string {
  if (status === "training") return "읽는 중";
  if (status === "untrained") return "자료 없음";
  if (status === "failed") return hasChunks ? "일부 실패" : "실패";
  return "읽기 끝";
}
