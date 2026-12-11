/** 게시 확인: 바뀐 칸의 앞 값과 새 값, 게시할 수 없는 까닭. 확인하는 사이 초안이 바뀌면 다시 읽어 보여 준다 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ConfigChange } from "../../../../gencow/lib/config";
import { ErrorNote, Loading, Note, SMALL, toast } from "../ui";
import { BlockerList } from "../BlockerList";
import { ActionFailure, bump, errText, useAct, useRead } from "../../lib/hooks";
import { COSTLY_MODEL_WARNING, changeText } from "../../lib/labels";
import type { AgentInfo } from "../../lib/types";

type Preview = { draftRev: number; published: boolean; publishedAt: string | null; changes: ConfigChange[]; blockers: string[]; warnings?: string[] };
const LONG = 80;

function Value({ title, text }: { title: string; text: string }) {
  return (
    <div className="min-w-0 rounded-md bg-muted/60 p-2">
      <div className="text-[11px] font-semibold text-muted-foreground">{title}</div>
      {text.length > LONG || text.split("\n").length > 3 ? (
        <details>
          <summary className="rounded-xs text-xs break-words outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{text.slice(0, 60)}… 모두 보기</summary>
          <div className="mt-1 max-h-52 overflow-y-auto text-xs break-words whitespace-pre-wrap">{text}</div>
        </details>
      ) : <div className="text-xs break-words whitespace-pre-wrap">{text}</div>}
    </div>
  );
}

export function ChangeList({ changes, first }: { changes: ConfigChange[]; first: boolean }) {
  return (
    <ul className="flex flex-col gap-3">
      {changes.map((c) => (
        <li key={c.path}>
          <div className="mb-1 text-sm font-medium">{c.label}</div>
          <div className={first ? "" : "grid gap-1.5 sm:grid-cols-2"}>
            {!first && <Value title="앞 값" text={changeText(c.path, c.before)} />}
            <Value title={first ? "값" : "새 값"} text={changeText(c.path, c.after)} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function PublishDialog({ agent, onClose }: { agent: AgentInfo; onClose: () => void }) {
  const { data, error } = useRead<Preview>("publish_preview", { agentId: agent.id });
  const act = useAct();
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const publish = async () => {
    if (!data) return;
    setBusy(true); setProblem(null);
    try { await act("publish", { agentId: agent.id, draftRev: data.draftRev }); toast("게시했습니다."); onClose(); }
    catch (e) {
      const code = e instanceof ActionFailure ? e.err.code : "";
      setProblem(code === "STALE_DRAFT" ? "그 사이 바뀌었습니다. 아래의 새 목록을 확인한 뒤 다시 게시하세요." : errText(e));
      bump(); // 목록과 차단 이유를 다시 읽는다
    } finally { setBusy(false); }
  };
  const nothing = !!data && data.published && !data.changes.length;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>게시 확인</DialogTitle>
          <DialogDescription>{data && !data.published ? "처음 게시합니다. 아래 설정이 검색 화면에 적용됩니다." : "아래의 바뀐 것이 검색 화면에 적용됩니다."}</DialogDescription>
        </DialogHeader>
        <ErrorNote error={error} />
        <ErrorNote error={problem} />
        {!data && !error && <Loading />}
        {data?.warnings?.includes("COSTLY_MODEL") && <Note tone="warning"><strong>비용이 큰 모델 등급입니다.</strong> {COSTLY_MODEL_WARNING}</Note>}
        {data && data.blockers.length > 0 && <Note tone="warning" role="alert"><strong>아직 게시할 수 없습니다.</strong><BlockerList blockers={data.blockers} agentId={agent.id} onNavigate={onClose} /></Note>}
        {nothing && <p className="text-sm">게시본과 같습니다. 게시하지 않은 변경이 없습니다.</p>}
        {data && data.changes.length > 0 && (data.published
          ? <ChangeList changes={data.changes} first={false} />
          : <details><summary className="rounded-xs text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">게시할 설정 {data.changes.length}개 보기</summary><div className="mt-3"><ChangeList changes={data.changes} first /></div></details>)}
        {agent.status === "paused" && <p className={SMALL}>멈춘 에이전트는 게시해도 멈춘 상태입니다.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>닫기</Button>
          <Button disabled={busy || !data || data.blockers.length > 0 || nothing} onClick={() => void publish()}>{busy ? "게시하는 중…" : "게시"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
