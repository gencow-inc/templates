/** 개요: 모델 등급, 자료 상태, 지시문 틀과 두 칸 */
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { TEMPLATES, TEMPLATE_LABEL, TEMPLATE_TEXT, type TemplateId } from "../../../../gencow/lib/config";
import { INSTRUCTIONS_MAX } from "../../../../gencow/constants";
import { FormDialog, LinkButton, SMALL } from "../ui";
import { Counter, FieldProblem, Section, SelectBox, SelectField, charCount } from "../forms";
import { LearningBadge, TYPE_LABEL } from "../sources/status";
import { editDraft } from "../../lib/autosave";
import { COSTLY_MODEL_WARNING, MODEL_OPTIONS } from "../../lib/labels";
import { agentPath } from "../../routes";
import type { SourceType } from "../../lib/types";
import type { TabProps } from "./shared";

const TEMPLATE_OPTIONS = TEMPLATES.map((t) => ({ value: t, label: `틀: ${TEMPLATE_LABEL[t]}` }));

export function OverviewTab({ agent, cfg, problem }: TabProps) {
  const [apply, setApply] = useState<TemplateId | null>(null);
  const { general, guardrails, template } = cfg.instructions;
  const used = charCount(general) + charCount(guardrails);
  const byType = Object.entries(agent.stats.byType).map(([t, n]) => `${TYPE_LABEL[t as SourceType] ?? t} ${n}`).join(" · ");
  const choose = (t: TemplateId) => {
    const next = TEMPLATE_TEXT[t];
    // 적어 둔 글이 없거나 같으면 묻지 않는다
    if ((!general.trim() && !guardrails.trim()) || (general === next.general && guardrails === next.guardrails)) editDraft({ instructions: { template: t, ...next } });
    else setApply(t);
  };
  return (
    <div className="flex flex-col gap-4">
      <SelectField label="모델 등급" value={cfg.model} options={MODEL_OPTIONS} onChange={(v) => editDraft({ model: v })}
        description={cfg.model === "quality" ? <span className="text-warning">{COSTLY_MODEL_WARNING}</span> : undefined} />
      <Section title="자료" actions={<LinkButton to={agentPath(agent.id, "sources")} size="sm">자료 관리<ArrowRight aria-hidden="true" /></LinkButton>}>
        <div className="flex flex-wrap items-center gap-2 text-sm"><LearningBadge learning={agent.learning} /><span>{agent.stats.sources}개</span>{byType && <span className="text-muted-foreground">{byType}</span>}</div>
        {agent.stats.chunks === 0 && <p className={SMALL}>검색할 수 있는 자료가 아직 없어 미리보기는 "근거 없음"으로 답합니다.</p>}
        <p className={SMALL}>자료는 게시를 기다리지 않고 바로 적용합니다.</p>
      </Section>
      <Section title="지시문">
        <SelectBox label="지시문 틀 다시 고르기" value={template} options={TEMPLATE_OPTIONS} onChange={(v) => choose(v as TemplateId)} className="w-full" />
        {/* 같은 틀은 고르기에서 다시 고를 수 없어 따로 둔다 */}
        {template !== "blank" && (general !== TEMPLATE_TEXT[template].general || guardrails !== TEMPLATE_TEXT[template].guardrails) && (
          <Button type="button" variant="link" size="sm" className="h-auto self-start p-0" onClick={() => setApply(template)}>지금 틀의 글로 다시 채우기</Button>
        )}
        <Field>
          <FieldLabel htmlFor="ins-general">일반 지시문</FieldLabel>
          <Textarea id="ins-general" rows={9} className="max-h-[28rem]" value={general} aria-describedby="ins-count" onChange={(e) => editDraft({ instructions: { general: e.target.value } })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="ins-guard">지킬 것</FieldLabel>
          <Textarea id="ins-guard" rows={5} className="max-h-80" value={guardrails} aria-describedby="ins-guard-note ins-count" onChange={(e) => editDraft({ instructions: { guardrails: e.target.value } })} />
          <FieldDescription id="ins-guard-note">"지킬 것"은 모델에게 주는 지시일 뿐 서버가 강제하지 않습니다. 악용을 막는 설정은 가드레일 화면에 있습니다.</FieldDescription>
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-2"><span className={SMALL}>두 칸을 합쳐 남은 글자 {Math.max(0, INSTRUCTIONS_MAX - used).toLocaleString("ko-KR")}자</span><Counter id="ins-count" used={used} max={INSTRUCTIONS_MAX} /></div>
        <FieldProblem message={problem("instructions")} />
        <p className={SMALL}>근거만 쓰기, 번호 달기 같은 기본 규칙은 항상 적용됩니다. 비밀은 적지 마세요. 모델에 지금 시각을 주지 않으므로 업무 시간 같은 시간 조건은 지켜진다고 보장할 수 없습니다.</p>
      </Section>
      <FormDialog open={!!apply} onOpenChange={(o) => !o && setApply(null)} title="지시문을 틀의 글로 덮을까요?" submitLabel="덮어쓰기" danger
        description={apply ? `"${TEMPLATE_LABEL[apply]}" 틀의 글이 일반 지시문과 지킬 것을 덮습니다. 지금 적은 글은 없어집니다.` : ""}
        onSubmit={async () => { editDraft({ instructions: { template: apply!, ...TEMPLATE_TEXT[apply!] } }); }} />
    </div>
  );
}
