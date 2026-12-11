/** "답의 근거 보기": 모델에 준 조각 전부와 답의 상태. 점수는 보이지 않는다 */
import { EvidenceText } from "@/lib/evidence-text";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ErrorNote, LinkButton, Loading, SMALL } from "../ui";
import { AnswerStateBadge } from "../AnswerStateBadge";
import { useRead } from "../../lib/hooks";
import { agentPath } from "../../routes";
import { readableUrl } from "@/lib/readable-url";

type Evidence = {
  state: string | null; noCitation: boolean; retrieved: number | null;
  items: { no: number; title: string; section: string; text: string | null; cited: boolean; url: string | null }[];
};

function Body({ agentId, messageId, conversationId }: { agentId: number; messageId: number; conversationId: number | null }) {
  const { data, error } = useRead<Evidence>("preview_evidence", { agentId, messageId });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
      <ErrorNote error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <AnswerStateBadge state={data.state} noCitation={data.noCitation} />
            <span className={SMALL}>검색한 조각 {data.retrieved ?? "—"} · 답에 쓴 근거 {data.items.filter((i) => i.cited).length}</span>
          </div>
          {!data.items.length && <p className={SMALL}>모델에 준 조각이 없습니다.</p>}
          <ol className="flex flex-col gap-3">
            {data.items.map((i) => (
              <li key={i.no} className="min-w-0 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold tabular-nums">[{i.no}]</span>
                  <span className="min-w-0 font-medium break-words">{i.title}</span>
                  <Badge variant={i.cited ? "success" : "muted"}>{i.cited ? "답에 씀" : "쓰지 않음"}</Badge>
                </div>
                {i.section && <div className={`${SMALL} mt-0.5 break-words`}>{i.section}</div>}
                {i.url && <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-xs break-all text-primary underline underline-offset-2">{readableUrl(i.url)}</a>}
                <div className="mt-2 text-xs break-words">{i.text ? <EvidenceText text={i.text} /> : <span className="text-muted-foreground">자료가 바뀌어 제목만 남았습니다.</span>}</div>
              </li>
            ))}
          </ol>
          {conversationId && <LinkButton to={`${agentPath(agentId, "conversations")}?channel=preview&id=${conversationId}&panel=revise&msg=${messageId}`} className="self-start">이 답 고치기</LinkButton>}
        </>
      )}
    </div>
  );
}

export function EvidenceSheet({ agentId, messageId, conversationId, onClose }: { agentId: number; messageId: number | null; conversationId: number | null; onClose: () => void }) {
  return (
    <Sheet open={messageId !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-2 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader><SheetTitle>답의 근거</SheetTitle><SheetDescription>모델에 준 조각입니다. 관리자에게만 보입니다.</SheetDescription></SheetHeader>
        {messageId !== null && <Body agentId={agentId} messageId={messageId} conversationId={conversationId} />}
      </SheetContent>
    </Sheet>
  );
}
