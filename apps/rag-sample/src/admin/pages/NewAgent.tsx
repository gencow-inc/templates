/** 새 에이전트 마법사: ① 이름·틀·하는 일 → ② 자료 → ③ 확인하고 시험하기. ①을 마치면 draft 에이전트가 생긴다 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { TEMPLATES, TEMPLATE_LABEL, type TemplateId } from "../../../gencow/lib/config";
import { ErrorNote, LinkButton, Loading, PageHeader, PAGE_NARROW, SMALL } from "../components/ui";
import { errText, go, query, useAct, useRead } from "../lib/hooks";
import { PATHS, agentPath } from "../routes";
import { SourceAddPanel } from "../components/sources/SourceAddPanel";
import type { Me } from "../lib/me";

const TEMPLATE_HINT: Record<TemplateId, string> = { homepage: "방문자가 찾는 정보를 안내합니다.", support: "이용 방법과 문제 해결을 돕습니다.", sales: "제품과 서비스를 설명합니다.", blank: "지시문을 빈 칸에서 직접 씁니다." };
const STEPS = ["이름과 하는 일", "자료", "확인하고 시험하기"];

export function NewAgent({ me, loc }: { me: Me; loc: string }) {
  const q = query(loc), agentId = Number(q.get("agent")) || 0;
  const step = agentId ? (q.get("step") === "3" ? 3 : 2) : 1;
  return (
    <div className={PAGE_NARROW}>
      <PageHeader title="새 에이전트" />
      <ol className="mb-5 flex flex-wrap gap-2" aria-label="만들기 단계">
        {STEPS.map((s, i) => <li key={s} aria-current={step === i + 1 ? "step" : undefined} className={cn("rounded-full border px-3 py-1 text-xs", step === i + 1 ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground")}>{i + 1}. {s}</li>)}
      </ol>
      {step === 1 && <StepName />}
      {step === 2 && <StepSources me={me} agentId={agentId} />}
      {step === 3 && <StepReview agentId={agentId} />}
    </div>
  );
}

function StepName() {
  const act = useAct();
  const [name, setName] = useState(""), [template, setTemplate] = useState<TemplateId>("homepage"), [job, setJob] = useState("");
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { const r = await act<{ agentId: number }>("agent_create", { name, template, job: job.trim() || undefined }); go(`${PATHS.newAgent}?agent=${r.agentId}&step=2`, true); }
    catch (err) { setError(errText(err)); setBusy(false); }
  };
  return (
    <form onSubmit={submit}>
      <FieldGroup>
        <Field><FieldLabel htmlFor="new-name">이름</FieldLabel><Input id="new-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 고객 지원 도우미" /></Field>
        <Field>
          <FieldLabel id="template-label">지시문 틀</FieldLabel>
          <RadioGroup aria-labelledby="template-label" value={template} onValueChange={(v) => setTemplate(v as TemplateId)} className="grid gap-2 sm:grid-cols-2">
            {TEMPLATES.map((t) => (
              <Label key={t} className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 has-data-checked:border-primary has-data-checked:bg-accent">
                <RadioGroupItem value={t} className="mt-0.5" />
                <span><span className="block font-medium">{TEMPLATE_LABEL[t]}</span><span className={SMALL}>{TEMPLATE_HINT[t]}</span></span>
              </Label>
            ))}
          </RadioGroup>
        </Field>
        <Field><FieldLabel htmlFor="new-job">하는 일 (선택)</FieldLabel><Textarea id="new-job" maxLength={500} rows={3} value={job} onChange={(e) => setJob(e.target.value)} placeholder="예: 우리 쇼핑몰의 배송과 환불을 안내한다" /><FieldDescription>지시문의 첫 줄이 됩니다. 나중에 고칠 수 있습니다.</FieldDescription></Field>
        <ErrorNote error={error} />
        <div className="flex gap-2"><Button type="submit" disabled={busy || !name.trim()}>다음</Button><LinkButton to={PATHS.agents} variant="ghost">취소</LinkButton></div>
      </FieldGroup>
    </form>
  );
}

function StepSources({ me, agentId }: { me: Me; agentId: number }) {
  return (
    <div className="flex flex-col gap-4">
      <SourceAddPanel agentId={agentId} webEnabled={me.features.web} />
      <div className="flex gap-2">
        <Button onClick={() => go(`${PATHS.newAgent}?agent=${agentId}&step=3`)}>다음</Button>
        <Button variant="ghost" onClick={() => go(`${PATHS.newAgent}?agent=${agentId}&step=3`)}>건너뛰기</Button>
      </div>
      <p className={SMALL}>읽는 동안 이 화면을 떠나도 됩니다. 목록의 "이어서 만들기"로 돌아올 수 있습니다.</p>
    </div>
  );
}

function StepReview({ agentId }: { agentId: number }) {
  const { data, error } = useRead<any>("agent_get", { agentId }, { pollMs: 3000 });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const ready = data.stats.chunks > 0;
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-[8rem_1fr] gap-y-2 rounded-xl border bg-card p-4 text-sm">
        <dt className="text-muted-foreground">이름</dt><dd>{data.name}</dd>
        <dt className="text-muted-foreground">지시문 틀</dt><dd>{TEMPLATE_LABEL[data.draftConfig.instructions.template as TemplateId]}</dd>
        <dt className="text-muted-foreground">자료</dt><dd>{data.stats.sources}개 · {data.learning.label}</dd>
        <dt className="text-muted-foreground">읽은 글자</dt><dd>{data.stats.chars.toLocaleString("ko-KR")}자</dd>
      </dl>
      {!ready && data.learning.status === "training" && <Loading>첫 자료를 읽는 중입니다. 읽히면 시험할 수 있습니다.</Loading>}
      {!ready && data.learning.status !== "training" && <p className="text-sm">아직 검색할 자료가 없습니다. 플레이그라운드에서는 "근거 없음"으로 답합니다.</p>}
      <div className="flex gap-2">
        <LinkButton to={agentPath(agentId)} variant="default">플레이그라운드에서 시험하기</LinkButton>
        <LinkButton to={`${PATHS.newAgent}?agent=${agentId}&step=2`} variant="ghost">자료 더 넣기</LinkButton>
      </div>
    </div>
  );
}
