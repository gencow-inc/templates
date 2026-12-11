/** 에이전트 목록: 카드, 그룹, 이름 바꾸기·복제·그룹 옮기기·삭제, 오늘 답변 수 */
import { useState } from "react";
import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { A, AgentBadge, EmptyState, ErrorNote, FormDialog, LinkButton, Loading, Meter, PageHeader, PAGE, SMALL, toast } from "../components/ui";
import { go, useAct, useRead } from "../lib/hooks";
import { useUiStore } from "../stores/uiStore";
import { PATHS, agentPath } from "../routes";

type Card = {
  id: number; name: string; groupName: string | null; status: string; learning: { status: string; label: string }; sourceCount: number;
  recent: { conversations: number; noBasis: number }; unpublishedChanges: number;
};
type Dialog = { kind: "rename" | "group" | "duplicate" | "delete" | "group-rename"; agent?: Card; group?: string } | null;

export function Agents() {
  const { data, error, loading } = useRead<{ items: Card[]; today: { answers: number; limit: number | null } }>("agent_list");
  const [dialog, setDialog] = useState<Dialog>(null);
  const collapsed = useUiStore((s) => s.collapsed), toggle = useUiStore((s) => s.toggle);
  const items = data?.items ?? [];
  const groups = [...new Set(items.map((a) => a.groupName).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, "ko"));
  const sections: { name: string | null; agents: Card[] }[] = [...groups.map((g) => ({ name: g, agents: items.filter((a) => a.groupName === g) })), { name: null, agents: items.filter((a) => !a.groupName) }].filter((s) => s.agents.length);

  return (
    <div className={PAGE}>
      <PageHeader title="에이전트" actions={<LinkButton to={PATHS.newAgent} variant="default"><Plus aria-hidden="true" />새 에이전트</LinkButton>} />
      <ErrorNote error={error} />
      {loading && !data && <Loading />}
      {data && !items.length && <EmptyState title="아직 에이전트가 없습니다" action={<LinkButton to={PATHS.newAgent} variant="default">첫 에이전트 만들기</LinkButton>}>자료를 넣으면 그 자료를 근거로 답하는 챗봇을 만들 수 있습니다.</EmptyState>}
      <div className="flex flex-col gap-6">
        {sections.map((s) => {
          const key = `group:${s.name ?? ""}`, closed = !!collapsed[key], showTitle = groups.length > 0;
          return (
            <section key={key} aria-label={s.name ?? "묶음 없음"}>
              {showTitle && (
                <div className="mb-2 flex items-center gap-2">
                  <Button variant="ghost" size="sm" aria-expanded={!closed} onClick={() => toggle(key)}>{closed ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}{s.name ?? "묶음 없음"} <span className="text-muted-foreground">{s.agents.length}</span></Button>
                  {s.name && <Button variant="link" size="sm" onClick={() => setDialog({ kind: "group-rename", group: s.name! })}>이름 바꾸기</Button>}
                </div>
              )}
              {!closed && <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{s.agents.map((a) => <AgentCard key={a.id} a={a} open={setDialog} />)}</ul>}
            </section>
          );
        })}
      </div>
      {data && items.length > 0 && (
        <div className="mt-6 max-w-sm rounded-xl border bg-card p-4">
          <Meter label="앱 전체의 오늘 답변" used={data.today.answers} limit={data.today.limit} />
          {data.today.limit === null && <p className={`${SMALL} mt-2`}>하루 한도가 없으면 AI를 부르지 않습니다. <A to={PATHS.settings} className="underline">설정에서 정하기</A></p>}
        </div>
      )}
      <AgentDialogs dialog={dialog} close={() => setDialog(null)} groups={groups} />
    </div>
  );
}

function AgentCard({ a, open }: { a: Card; open: (d: Dialog) => void }) {
  return (
    <li className="relative flex flex-col gap-3 rounded-xl border bg-card p-4 hover:border-ring/60">
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 truncate font-semibold"><A to={agentPath(a.id)} className="rounded-xs outline-none after:absolute after:inset-0 focus-visible:ring-[3px] focus-visible:ring-ring/50">{a.name}</A></h2>
        <div className="relative z-10 flex items-center gap-1">
          <AgentBadge status={a.status} />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`${a.name} 더보기`} />}><MoreHorizontal aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onClick={() => open({ kind: "rename", agent: a })}>이름 바꾸기</DropdownMenuItem>
              <DropdownMenuItem onClick={() => open({ kind: "duplicate", agent: a })}>복제</DropdownMenuItem>
              <DropdownMenuItem onClick={() => open({ kind: "group", agent: a })}>그룹 옮기기</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => open({ kind: "delete", agent: a })}>삭제</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Badge variant={(a.learning.status === "failed" ? "danger" : a.learning.status === "training" ? "info" : "muted") as any}>{a.learning.label}</Badge>
        <span className="text-muted-foreground">자료 {a.sourceCount}개</span>
        {a.unpublishedChanges > 0 && <Badge variant={"warning" as any}>게시하지 않은 변경 {a.unpublishedChanges}</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-2 text-center">
        {([["최근 7일 대화", a.recent.conversations], ["근거 없음", a.recent.noBasis]] as const).map(([l, v]) => (
          <div key={l} className="rounded-lg bg-muted/60 px-1 py-2"><dt className="text-[11px] text-muted-foreground">{l}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>
        ))}
      </dl>
      {a.status === "draft" && a.sourceCount === 0 && <div className="relative z-10"><A to={`${PATHS.newAgent}?agent=${a.id}&step=2`} className="text-sm font-medium text-primary underline underline-offset-4">이어서 만들기</A></div>}
    </li>
  );
}

function AgentDialogs({ dialog, close, groups }: { dialog: Dialog; close: () => void; groups: string[] }) {
  const act = useAct();
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<Dialog>(null);
  if (dialog !== seen) { setSeen(dialog); setText(dialog?.kind === "rename" ? dialog.agent!.name : dialog?.kind === "group" ? dialog.agent!.groupName ?? "" : dialog?.kind === "group-rename" ? dialog.group! : ""); }
  const a = dialog?.agent;
  const props = { open: true, onOpenChange: (o: boolean) => { if (!o) close(); } };
  if (!dialog) return null;
  if (dialog.kind === "rename") return (
    <FormDialog {...props} title="이름 바꾸기" onSubmit={() => act("agent_rename", { agentId: a!.id, name: text })} disabled={!text.trim()}>
      <Field><FieldLabel htmlFor="agent-name">에이전트 이름</FieldLabel><Input id="agent-name" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} /><FieldDescription>검색 화면의 챗봇 목록에 이 이름이 보입니다.</FieldDescription></Field>
    </FormDialog>
  );
  if (dialog.kind === "group") return (
    <FormDialog {...props} title="그룹 옮기기" description="그룹은 모든 관리자에게 같이 보입니다. 검색 화면에는 나오지 않습니다." onSubmit={() => act("agent_set_group", { agentId: a!.id, group: text.trim() || null })}>
      <Field><FieldLabel htmlFor="agent-group">그룹 이름</FieldLabel><Input id="agent-group" value={text} maxLength={100} list="agent-groups" onChange={(e) => setText(e.target.value)} /><datalist id="agent-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist><FieldDescription>비우면 묶음에서 뺍니다.</FieldDescription></Field>
    </FormDialog>
  );
  if (dialog.kind === "group-rename") return (
    <FormDialog {...props} title="그룹 이름 바꾸기" description="이 그룹의 에이전트가 함께 바뀝니다." onSubmit={() => act("agent_group_rename", { from: dialog.group!, to: text })} disabled={!text.trim()}>
      <Field><FieldLabel htmlFor="group-name">새 이름</FieldLabel><Input id="group-name" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} /></Field>
    </FormDialog>
  );
  if (dialog.kind === "duplicate") return (
    <FormDialog {...props} title={`${a!.name} 복제`} submitLabel="복제" description="설정과 가드레일을 복사합니다. 자료, 대화, 차단 목록, 게시 상태는 복사되지 않습니다." onSubmit={async () => { const r = await act<{ agentId: number }>("agent_duplicate", { agentId: a!.id }); toast("복제했습니다."); go(agentPath(r.agentId)); }} />
  );
  return <DeleteAgentDialog agent={a!} open onOpenChange={props.onOpenChange} />;
}

export function DeleteAgentDialog({ agent, open, onOpenChange, after }: { agent: { id: number; name: string }; open: boolean; onOpenChange: (o: boolean) => void; after?: () => void }) {
  const act = useAct();
  const [confirm, setConfirm] = useState("");
  return (
    <FormDialog open={open} onOpenChange={(o) => { setConfirm(""); onOpenChange(o); }} title="에이전트 삭제" submitLabel="삭제" danger disabled={confirm.trim() !== agent.name}
      description="검색 화면에서 바로 사라지고 자료와 대화가 지워집니다. 되돌릴 수 없습니다. 사용량 기록은 남습니다."
      onSubmit={async () => { await act("agent_delete", { agentId: agent.id, confirmName: confirm }); toast("삭제했습니다."); after?.(); }}>
      <Field><FieldLabel htmlFor="confirm-name">확인을 위해 에이전트 이름 <strong>{agent.name}</strong>을 입력하세요</FieldLabel><Input id="confirm-name" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></Field>
    </FormDialog>
  );
}
