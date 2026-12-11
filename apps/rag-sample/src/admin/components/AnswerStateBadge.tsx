/** 답의 상태(근거 있음 / 근거 없음 / 인용 없음). 색 + 글자. 숫자 점수는 보이지 않는다 */
import { Badge } from "@/components/ui/badge";

export function AnswerStateBadge({ state, noCitation }: { state: string | null | undefined; noCitation?: boolean }) {
  if (state === "no_basis") return <Badge variant="warning">근거 없음</Badge>;
  if (state === "error") return <Badge variant="danger">실패</Badge>;
  if (state === "stopped") return <Badge variant="muted">멈춤</Badge>;
  if (state === "limited") return <Badge variant="warning">한도</Badge>;
  return noCitation ? <Badge variant="info">인용 없음</Badge> : <Badge variant="success">근거 있음</Badge>;
}
