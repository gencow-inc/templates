/** 플레이그라운드의 위: 상태, 저장 상태, 게시하지 않은 변경, 변경 버리기, 게시 */
import { useState } from "react";
import { Check } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { AgentBadge, FormDialog, H1, Note, SMALL, toast, useBusy } from "../ui";
import { bump, errCode, errText, useAct, useCall } from "../../lib/hooks";
import { flushDraft, overwriteDraft, takeServerDraft } from "../../lib/autosave";
import { hasUnsaved, useDraftStore } from "../../stores/draftStore";
import type { AgentInfo } from "../../lib/types";
import { PublishDialog } from "./PublishDialog";

function SaveStatus() {
  const state = useDraftStore((s) => s.state), unsaved = useDraftStore(hasUnsaved), savedAt = useDraftStore((s) => s.savedAt);
  const text = state === "error" ? "저장 실패" : state === "invalid" ? "저장 실패" : state === "conflict" ? "저장 멈춤" : unsaved ? "저장 중…" : savedAt ? "저장됨" : "";
  return (
    <span role="status" className={cn("flex items-center gap-1 text-xs", state === "error" || state === "invalid" || state === "conflict" ? "font-medium text-danger" : "text-muted-foreground")}>
      {text === "저장 중…" && <Spinner role="presentation" aria-label={undefined} aria-hidden="true" className="size-3" />}
      {text === "저장됨" && <Check aria-hidden="true" className="size-3" />}
      {text}
    </span>
  );
}

/** 저장 실패와 "다른 사람이 바꿨습니다" */
function SaveProblem({ agent }: { agent: AgentInfo }) {
  const state = useDraftStore((s) => s.state), error = useDraftStore((s) => s.error), mine = useDraftStore((s) => s.agentId === agent.id);
  const call = useCall();
  const [busy, wrap] = useBusy();
  if (!mine || (state !== "error" && state !== "invalid" && state !== "conflict")) return null;
  const latest = () => call<AgentInfo>("agent_get", { agentId: agent.id });
  if (state === "conflict") return (
    <Note tone="warning" role="alert" className="mt-3">
      <strong>다른 사람이 바꿨습니다.</strong> 다시 읽으면 저장하지 않은 내 변경은 없어집니다. 덮어쓰면 내가 고친 칸만 지금 설정 위에 저장합니다.
      <span className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void wrap(async () => { const a = await latest(); takeServerDraft(a.draftRev); bump(); })}>다시 읽기</Button>
        <Button size="sm" variant={"danger" as any} disabled={busy} onClick={() => void wrap(async () => { const a = await latest(); await overwriteDraft(a.draftRev); })}>덮어쓰기</Button>
      </span>
    </Note>
  );
  return (
    <Note tone="danger" role="alert" className="mt-3">
      {error}{state === "invalid" ? " 값을 고치면 다시 저장합니다." : ""}
      <span className="mt-2 flex flex-wrap gap-2">
        {state === "error" && <Button size="sm" variant="outline" onClick={() => void flushDraft()}>다시 시도</Button>}
        <Button size="sm" variant="ghost" onClick={() => { takeServerDraft(agent.draftRev); bump(); }}>저장하지 않은 변경 버리기</Button>
      </span>
    </Note>
  );
}

export function TopBar({ agent }: { agent: AgentInfo }) {
  const act = useAct(), call = useCall();
  const [dialog, setDialog] = useState<"publish" | "discard" | null>(null);
  const [opening, setOpening] = useState(false);
  const changes = agent.publishedConfig ? agent.changes.length : 0;
  const openPublish = async () => {
    setOpening(true);
    const saved = await flushDraft();
    setOpening(false);
    if (!saved) return toast.error("저장하지 못한 변경이 있습니다. 저장 상태를 먼저 확인하세요.");
    setDialog("publish");
  };
  const discard = async () => {
    // 저장 중인 것을 끝낸 뒤 지금 rev로 버린다. 저장하지 못한 변경도 함께 버린다
    await flushDraft();
    const latest = await call<AgentInfo>("agent_get", { agentId: agent.id });
    takeServerDraft(latest.draftRev);
    try { const r = await act<{ draftRev: number }>("draft_discard", { agentId: agent.id, draftRev: latest.draftRev }); takeServerDraft(r.draftRev); toast("게시본으로 되돌렸습니다."); }
    catch (e) { bump(); throw new Error(errCode(e) === "STALE_DRAFT" ? "그 사이 초안이 바뀌었습니다. 다시 눌러 주세요." : errText(e)); }
  };
  return (
    <div className="border-b bg-card px-4 py-3 md:px-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2"><h1 className={H1}>플레이그라운드</h1><AgentBadge status={agent.status} /><SaveStatus /></div>
        <div className="flex flex-wrap items-center gap-2">
          {changes > 0 && <Button variant="outline" size="sm" className="border-transparent bg-warning-soft text-warning" onClick={() => void openPublish()}>게시하지 않은 변경 {changes}</Button>}
          {!agent.publishedConfig && <Badge variant="muted">게시한 적 없음</Badge>}
          {agent.publishedConfig && <Button variant="outline" size="sm" disabled={!changes} onClick={() => setDialog("discard")}>변경 버리기</Button>}
          <Button size="sm" disabled={opening} onClick={() => void openPublish()}>게시{changes > 0 && <span aria-hidden="true" className="size-1.5 rounded-full bg-primary-foreground" />}</Button>
        </div>
      </div>
      <p className={cn(SMALL, "mt-1")}>고치면 초안에 저장합니다. 검색 화면에는 게시해야 적용됩니다.</p>
      <SaveProblem agent={agent} />
      {dialog === "publish" && <PublishDialog agent={agent} onClose={() => setDialog(null)} />}
      <FormDialog open={dialog === "discard"} onOpenChange={(o) => !o && setDialog(null)} title="게시하지 않은 변경을 버릴까요?" submitLabel="변경 버리기" danger
        description="초안을 지금 게시본으로 덮습니다. 되돌릴 수 없습니다. 자료와 가드레일은 바뀌지 않습니다." onSubmit={discard} />
    </div>
  );
}
