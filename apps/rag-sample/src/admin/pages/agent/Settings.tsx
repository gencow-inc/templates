/** 설정: 이름, 정보, 멈춤, 한도 링크, 위험 구역 */
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { TITLE_MAX } from "../../../../gencow/constants";
import { AgentBadge, FormDialog, LinkButton, PageHeader, PAGE_NARROW, SMALL, toast, useBusy } from "../../components/ui";
import { CopyButton, Section } from "../../components/forms";
import { PauseSection } from "../../components/PauseDialog";
import { LearningBadge, TYPE_LABEL } from "../../components/sources/status";
import { DeleteAgentDialog } from "../Agents";
import { go, useAct } from "../../lib/hooks";
import { fmtNum, fmtTime } from "../../lib/format";
import { PATHS, agentPath } from "../../routes";
import type { AgentInfo, SourceType } from "../../lib/types";

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-y-2">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words max-sm:mb-2">{v}</dd></div>)}</dl>;
}

export function Settings({ agent }: { agent: AgentInfo }) {
  const act = useAct();
  const [busy, wrap] = useBusy();
  const [name, setName] = useState({ from: agent.name, value: agent.name });
  if (name.from !== agent.name) setName({ from: agent.name, value: agent.name });
  const [dialog, setDialog] = useState<"conversations" | "agent" | null>(null);
  const rename = (e: FormEvent) => { e.preventDefault(); void wrap(() => act("agent_rename", { agentId: agent.id, name: name.value }), "이름을 바꿨습니다."); };
  const idRow = (value: string, label: string) => <span className="flex flex-wrap items-center gap-2"><code className="font-mono text-xs break-all">{value}</code><CopyButton text={value} ariaLabel={`${label} 복사`} /></span>;
  return (
    <div className={`${PAGE_NARROW} flex flex-col gap-4`}>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">설정<AgentBadge status={agent.status} /></span>} sub="일반" />
      <Section title="이름">
        <form onSubmit={rename} className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor="agent-settings-name">에이전트 이름</FieldLabel>
            <Input id="agent-settings-name" maxLength={TITLE_MAX} value={name.value} onChange={(e) => setName({ from: agent.name, value: e.target.value })} />
            <FieldDescription>검색 화면의 챗봇 목록에도 이 이름이 보입니다. 바로 적용합니다.</FieldDescription>
          </Field>
          <Button type="submit" className="self-start" disabled={busy || !name.value.trim() || name.value.trim() === agent.name}>저장 (바로 적용)</Button>
        </form>
      </Section>
      <Section title="정보">
        <Rows rows={[
          ["에이전트 ID", idRow(String(agent.id), "에이전트 ID")],
          ["공개 ID", idRow(agent.publicId, "공개 ID")],
          ["학습 상태", <LearningBadge learning={agent.learning} />],
          ["읽은 글자", `${fmtNum(agent.stats.chars)}자`],
          ["검색 조각", `${fmtNum(agent.stats.chunks)}개`],
          ["자료", `${fmtNum(agent.stats.sources)}개${Object.keys(agent.stats.byType).length ? ` (${Object.entries(agent.stats.byType).map(([t, n]) => `${TYPE_LABEL[t as SourceType] ?? t} ${n}`).join(", ")})` : ""}`],
          ["만든 때", fmtTime(agent.createdAt)],
          ["마지막 대화", fmtTime(agent.lastConversationAt)],
          ["게시", agent.publishedAt ? `${fmtTime(agent.publishedAt)}에 마지막으로 게시` : "게시한 적 없음"],
        ]} />
        <p className={SMALL}>게시 전에는 관리자만 미리보기로 씁니다. 게시하면 검색 화면의 챗봇 목록에 나옵니다.</p>
      </Section>
      <Section title="하루 답변 한도" actions={<LinkButton size="sm" to={agentPath(agent.id, "guardrails")}>가드레일에서 정하기</LinkButton>}>
        <p className="text-sm">오늘 {fmtNum(agent.limits.agentToday)} / {agent.limits.agentDaily === null ? "정하지 않음" : fmtNum(agent.limits.agentDaily)}</p>
      </Section>
      <PauseSection agent={agent} />
      <Section title="위험 구역" description="되돌릴 수 없는 일입니다." className="border-danger/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 basis-56 text-sm">검색 화면과 미리보기의 모든 대화를 지웁니다. 사용량 기록은 남습니다.</p>
            <Button variant={"danger" as any} onClick={() => setDialog("conversations")}>모든 대화 삭제</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <p className="min-w-0 flex-1 basis-56 text-sm">에이전트와 그 자료, 대화를 지웁니다.</p>
            <Button variant={"danger" as any} onClick={() => setDialog("agent")}>에이전트 삭제</Button>
          </div>
        </Section>
      {dialog === "conversations" && <DeleteConversations agent={agent} onClose={() => setDialog(null)} />}
      {dialog === "agent" && <DeleteAgentDialog agent={agent} open onOpenChange={(o) => !o && setDialog(null)} after={() => go(PATHS.agents, true)} />}
    </div>
  );
}

function DeleteConversations({ agent, onClose }: { agent: AgentInfo; onClose: () => void }) {
  const act = useAct();
  const [confirm, setConfirm] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="모든 대화 삭제" submitLabel="모두 지우기" danger disabled={confirm.trim() !== agent.name}
      description="지금까지의 모든 대화(글, 근거, 평가)를 지웁니다. 되돌릴 수 없습니다. 사용량 기록은 남습니다."
      onSubmit={async () => { await act("conversation_delete_all", { agentId: agent.id, confirmName: confirm }); toast("삭제를 시작했습니다. 반영까지 잠시 걸릴 수 있습니다."); }}>
      <Field><FieldLabel htmlFor="confirm-delete-all">확인을 위해 에이전트 이름 <strong>{agent.name}</strong>을 입력하세요</FieldLabel><Input id="confirm-delete-all" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
    </FormDialog>
  );
}
