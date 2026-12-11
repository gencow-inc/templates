/** 자료의 종류와 상태를 화면 말로(읽기 중 / 읽기 끝 / 일부 실패 / 실패) */
import { Badge } from "@/components/ui/badge";
import { fmtNum, fmtSize } from "../../lib/format";
import type { SourceItem, SourceStatus, SourceType } from "../../lib/types";
import { MODE_LABEL, type WebDetail } from "./web";

export const TYPE_LABEL: Record<SourceType, string> = { file: "파일", text: "글", qa: "Q&A", web: "웹사이트" };
export const STATUS_LABEL: Record<SourceStatus, { label: string; variant: "info" | "success" | "warning" | "danger" }> = {
  queued: { label: "읽기 중", variant: "info" }, processing: { label: "읽기 중", variant: "info" }, review: { label: "쪽 고르기 필요", variant: "warning" },
  ready: { label: "읽기 끝", variant: "success" }, partial: { label: "일부 실패", variant: "warning" }, failed: { label: "실패", variant: "danger" },
};
export const isBusySource = (s: { status: string }) => s.status === "queued" || s.status === "processing";
export function SourceStatusBadge({ status }: { status: SourceStatus }) {
  const s = STATUS_LABEL[status] ?? STATUS_LABEL.failed;
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
export function LearningBadge({ learning }: { learning: { status: string; label: string } }) {
  const variant = learning.status === "failed" ? "danger" : learning.status === "training" ? "info" : learning.status === "trained" ? "success" : "muted";
  return <Badge variant={variant}>{learning.label}</Badge>;
}
export function summaryOf(s: SourceItem): string {
  const d = s.detail, parts: string[] = [];
  if (d.filename && d.filename !== s.title) parts.push(d.filename);
  if (d.sizeBytes !== undefined) parts.push(fmtSize(d.sizeBytes));
  if (d.questions !== undefined) parts.push(`질문 ${d.questions}개`);
  const web = s.type === "web" ? (d as unknown as WebDetail) : null;
  if (web) parts.push(MODE_LABEL[web.mode]);
  if (web?.collecting) parts.push(`${fmtNum(web.read)}쪽 읽음`);
  if (d.pages !== undefined) parts.push(`${d.pages}쪽`);
  if (web?.failed) parts.push(`못 읽음 ${web.failed}쪽`);
  parts.push(`${fmtNum(s.charCount)}자`);
  return parts.join(" · ");
}
/** 파일에서 읽지 않은 것이 있으면 알리는 줄들 */
export const missingNotes = (d: { truncatedAt?: number; removedParts?: number }) => [
  ...(d.truncatedAt ? [`파일이 길어 앞의 ${fmtNum(d.truncatedAt)}자만 읽었습니다. 나머지도 넣으려면 파일을 나눠 올리세요.`] : []),
  ...(d.removedParts ? [`변환할 때 머리글·바닥글 등으로 보고 ${fmtNum(d.removedParts)}곳을 뺐습니다. 읽은 글에서 빠진 것이 없는지 확인하세요.`] : []),
];
export const PUBLIC_WARNING = "여기에 넣는 자료는 질문하는 사람에게 알려질 수 있습니다. 비밀번호, 개인정보, 내부에만 두어야 하는 내용은 넣지 마세요.";
export const APPLY_NOW_NOTE = "읽기가 끝나면 게시하지 않아도 검색 화면의 답에 바로 반영됩니다.";
