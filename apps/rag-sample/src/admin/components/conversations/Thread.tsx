/** 대화 한 건. 질문은 항상 글자로 그리고, AI 답은 링크 없이 AnswerText로 그린다 */
import { useState } from "react";
import { ArrowLeft, Ban, Info, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { EvidenceText } from "@/lib/evidence-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AnswerText } from "@/lib/answer-text";
import { FormDialog, H2, SMALL, toast } from "../ui";
import { AnswerStateBadge } from "../AnswerStateBadge";
import { EditSourceDialog } from "../sources/SourceDialogs";
import { setQuery, useAct } from "../../lib/hooks";
import { fmtTime } from "../../lib/format";
import { CHANNEL_LABEL } from "../../lib/labels";
import { STATE_LABEL, whoText, type ConversationDetail, type ThreadMessage } from "./types";
import { readableUrl } from "@/lib/readable-url";

const ERROR_LABEL: Record<string, string> = { credit: "AI 크레딧이 부족해 답을 만들지 못했습니다." };

export function Thread({ agentId, conversation: c, revising }: { agentId: number; conversation: ConversationDetail; revising: number | null }) {
  const act = useAct();
  const [dialog, setDialog] = useState<"delete" | "person" | "ip" | null>(null);
  const [qa, setQa] = useState<number | null>(null);
  const person = c.who.kind === "user" ? "user" : "visitor", noPerson = c.who.kind === "guest" && !c.who.no;
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-col gap-2 border-b bg-card p-3">
        <Button variant="ghost" size="sm" className="self-start md:hidden" onClick={() => setQuery({ id: null, panel: null, msg: null }, false)}><ArrowLeft aria-hidden="true" />목록으로</Button>
        <h2 className={`${H2} break-words`}>{c.title || "대화"}</h2>
        <p className={`${SMALL} break-all`}>{whoText(c.who)} · {CHANNEL_LABEL[c.channel] ?? c.channel} · {STATE_LABEL[c.state]}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="xl:hidden" onClick={() => setQuery({ panel: "info", msg: null }, false)}><Info aria-hidden="true" />상세</Button>
          {c.channel !== "preview" && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}><Ban aria-hidden="true" />차단</DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuItem disabled={c.blocked[person] || noPerson} onClick={() => setDialog("person")}>{c.blocked[person] ? "이 사람은 차단했습니다" : `${whoText(c.who)} 차단`}</DropdownMenuItem>
                <DropdownMenuItem disabled={c.blocked.ip || !c.hasIp} onClick={() => setDialog("ip")}>{c.blocked.ip ? "이 IP는 차단했습니다" : !c.hasIp ? "IP 기록이 없습니다" : "이 IP 차단"}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button variant={"danger" as any} size="sm" onClick={() => setDialog("delete")}><Trash2 aria-hidden="true" />대화 삭제</Button>
        </div>
      </div>
      <ol className="flex flex-col gap-4 p-3" aria-label="대화의 글">
        {c.messages.map((m) => m.role === "visitor" ? (
          <li key={m.id} className="flex flex-col items-end">
            <span className="sr-only">질문, {fmtTime(m.at)}</span>
            <div className="max-w-[85%] rounded-xl bg-foreground px-3 py-2 break-words whitespace-pre-wrap text-background">{m.content}</div>
          </li>
        ) : <Answer key={m.id} m={m} active={revising === m.id} onOpenQa={setQa} />)}
      </ol>
      {qa !== null && <EditSourceDialog agentId={agentId} sourceId={qa} onClose={() => setQa(null)} />}
      <FormDialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)} title="이 대화를 지울까요?" submitLabel="지우기" danger
        description="글, 근거, 평가가 바로 지워지고 되돌릴 수 없습니다. 사용량 기록은 남습니다."
        onSubmit={async () => { await act("conversation_delete", { agentId, conversationIds: [c.id] }); toast("대화를 지웠습니다."); setQuery({ id: null, panel: null, msg: null }); }} />
      <FormDialog open={dialog === "person" || dialog === "ip"} onOpenChange={(o) => !o && setDialog(null)} title={dialog === "ip" ? "이 IP를 차단할까요?" : `${whoText(c.who)}을(를) 차단할까요?`} submitLabel="차단 (바로 적용)" danger
        description={`차단하면 이 에이전트가 바로 답하지 않습니다. ${dialog === "ip" ? "같은 IP를 쓰는 다른 사람도 막힐 수 있습니다." : person === "visitor" ? "브라우저 저장을 지우면 새 게스트가 될 수 있습니다." : "이 사용자의 모든 기기에 적용됩니다."} 가드레일에서 풀 수 있습니다.`}
        onSubmit={async () => { await act("block_add", { agentId, conversationId: c.id, kind: dialog === "ip" ? "ip" : person }); toast("차단했습니다."); }} />
    </div>
  );
}

function Answer({ m, active, onOpenQa }: { m: ThreadMessage; active: boolean; onOpenQa: (sourceId: number) => void }) {
  const cited = m.evidence.filter((e) => e.cited).length;
  return (
    <li className="flex min-w-0 flex-col items-start gap-1.5">
      <span className="sr-only">AI 답, {fmtTime(m.at)}</span>
      <div className={`max-w-[92%] rounded-xl border bg-card px-3 py-2 break-words ${active ? "ring-2 ring-ring" : ""}`}>
        {m.content
          ? <div className="flex flex-col gap-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5"><AnswerText text={m.content} cite={(no, k) => <sup key={k} className="ml-0.5 text-[0.7em] text-muted-foreground">[{no}]</sup>} /></div>
          : <p className="text-muted-foreground">{m.state === "stopped" ? "멈춘 답입니다. 받던 글은 저장하지 않습니다." : ERROR_LABEL[m.errorCode ?? ""] ?? "답을 만들지 못했습니다."}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <AnswerStateBadge state={m.state} noCitation={m.noCitation} />
        {m.truncated && <Badge variant="warning">길이 제한에서 끊김</Badge>}
        <span className={SMALL}>검색한 조각 {m.retrieved ?? "—"} · 답에 쓴 근거 {cited}</span>
        {m.feedback && <Badge variant={m.feedback === "up" ? "success" : "danger"}>{m.feedback === "up" ? <ThumbsUp aria-hidden="true" /> : <ThumbsDown aria-hidden="true" />}{m.feedback === "up" ? "도움 됨" : "도움 안 됨"}</Badge>}
        {m.revisedSourceId && <Badge variant="success">답을 고침</Badge>}
        <Button size="sm" variant={active ? "default" : "outline"} aria-pressed={active} onClick={() => setQuery({ panel: "revise", msg: m.id }, false)}>{m.revisedSourceId ? "고친 답 열기" : "답 고치기"}</Button>
      </div>
      {m.linkedQa.length > 0 && <div className="flex flex-wrap gap-1.5">{m.linkedQa.map((s) => <Button key={s.sourceId} size="sm" variant="ghost" className="h-auto max-w-full py-1 text-left whitespace-normal" onClick={() => onOpenQa(s.sourceId)}>연결된 Q&A 열기: {s.title}</Button>)}</div>}
      {m.evidence.length > 0 && (
        <details className="w-full max-w-[92%]">
          <summary className="w-fit rounded-xs text-xs font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">근거 펼치기 ({m.evidence.length})</summary>
          <ol className="mt-1.5 flex flex-col gap-1.5">
            {m.evidence.map((e) => (
              <li key={e.no} className="rounded-lg border bg-card p-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5"><span className="tabular-nums">[{e.no}]</span><span className="min-w-0 font-semibold break-words">{e.title}</span><Badge variant={e.cited ? "success" : "muted"}>{e.cited ? "답에 씀" : "쓰지 않음"}</Badge></div>
                {e.url && /^https?:\/\//i.test(e.url) && <a href={e.url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline underline-offset-2">{readableUrl(e.url)}</a>}
                <div className="mt-1 break-words text-muted-foreground">{e.excerpt ? <EvidenceText text={e.excerpt} /> : "자료가 바뀌어 제목만 남았습니다."}</div>
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}
