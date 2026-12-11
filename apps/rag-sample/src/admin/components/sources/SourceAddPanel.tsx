/** 새 에이전트 마법사의 자료 걸음: 웹사이트·파일·글·Q&A를 한 화면에 놓고, 공개 확인에 체크해야 "읽기 시작"이 눌린다 */
import { useId, useState } from "react";
import { Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { POLL_INGEST_MS } from "../../../../gencow/constants";
import { ErrorNote, Loading, Note, SMALL } from "../ui";
import { Section } from "../forms";
import { useRead } from "../../lib/hooks";
import type { SourceList } from "../../lib/types";
import { APPLY_NOW_NOTE, PUBLIC_WARNING, SourceStatusBadge, TYPE_LABEL, summaryOf, missingNotes } from "./status";
import { FileUploader } from "./FileUploader";
import { QaSourceForm, TextSourceForm } from "./SourceEditors";
import { WebSourceDialog } from "./WebSourceDialog";
import { WebPagesView } from "./WebPagesView";
import { SheetLikeDialog } from "./SourceDialogs";
import { usePolling } from "./usePolling";

export function SourceAddPanel({ agentId, webEnabled }: { agentId: number; webEnabled: boolean }) {
  const [confirmed, setConfirmed] = useState(false), [web, setWeb] = useState(false);
  const id = useId();
  const lock = { disabled: !confirmed, disabledReason: "위의 공개 확인에 체크해야 합니다." };
  return (
    <div className="flex flex-col gap-4">
      <Note tone="warning">{PUBLIC_WARNING} {APPLY_NOW_NOTE}</Note>
      <Label className="flex items-start gap-2 rounded-lg border bg-card p-3 leading-snug">
        <Checkbox id={`${id}-ok`} checked={confirmed} onCheckedChange={(v) => setConfirmed(!!v)} className="mt-0.5" />
        <span>질문하는 사람에게 알려져도 되는 자료만 넣겠습니다.</span>
      </Label>
      <AddedSources agentId={agentId} />
      {webEnabled && (
        <Section title="웹사이트" description="공개된 웹페이지를 읽습니다.">
          <Button type="button" variant="outline" className="self-start" disabled={!confirmed} onClick={() => setWeb(true)}><Globe aria-hidden="true" />웹사이트 추가</Button>
          <WebSourceDialog agentId={agentId} open={web} onOpenChange={setWeb} />
        </Section>
      )}
      <Section title="파일"><FileUploader agentId={agentId} {...lock} /></Section>
      <Section title="글"><TextSourceForm agentId={agentId} {...lock} /></Section>
      <Section title="Q&A" description="자주 받는 질문과 맞는 답을 직접 적습니다."><QaSourceForm agentId={agentId} {...lock} /></Section>
    </div>
  );
}

function AddedSources({ agentId }: { agentId: number }) {
  const [busy, setBusy] = useState(false);
  const [web, setWeb] = useState<{ id: number; title: string } | null>(null);
  const { data, error, loading } = useRead<SourceList>("source_list", { agentId, sort: "updated" }, { pollMs: busy ? POLL_INGEST_MS : null });
  usePolling(data?.busy, setBusy);
  return (
    <Section title={`넣은 자료${data ? ` ${data.sourceCount}개` : ""}`}>
      <ErrorNote error={error} />
      {loading && !data && <Loading />}
      {data && !data.items.length && <p className={SMALL}>아직 넣은 자료가 없습니다.</p>}
      {data && data.items.length > 0 && (
        <ul className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-lg border">
          {data.items.map((s) => (
            <li key={s.id} className="flex items-start justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm break-words"><span className="mr-1 text-muted-foreground">{TYPE_LABEL[s.type]}</span><span className="font-medium">{s.title}</span></div>
                <div className={SMALL}>{summaryOf(s)}</div>
                {s.errorText && <div className="text-xs text-danger">{s.errorText}</div>}
                {missingNotes(s.detail).map((n) => <div key={n} className="text-xs break-words text-warning">{n}</div>)}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <SourceStatusBadge status={s.status} />
                {s.type === "web" && <Button type="button" variant="outline" size="xs" aria-label={`${s.title} 쪽 목록`} onClick={() => setWeb({ id: s.id, title: s.title })}>{s.status === "review" ? "쪽 고르기" : "쪽 목록"}</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.items.length && <p className={SMALL}>최근 {data.items.length}개만 보입니다. 모두는 자료 화면에서 봅니다.</p>}
      {web && <SheetLikeDialog title={web.title} onClose={() => setWeb(null)}><WebPagesView agentId={agentId} sourceId={web.id} onApplied={() => setWeb(null)} /></SheetLikeDialog>}
    </Section>
  );
}
