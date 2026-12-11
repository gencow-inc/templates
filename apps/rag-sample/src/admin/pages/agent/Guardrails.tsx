/** 가드레일: 사용 한도, 한도 문구, 차단, 멈춤. 게시를 기다리지 않고 바로 적용한다 */
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { DAILY_LIMIT_MAX, GUARD_MESSAGE_MAX, IP_RATE_LIMIT_RANGE, IP_RATE_WINDOW_RANGE, MAX_MESSAGE_CHARS_MAX } from "../../../../gencow/constants";
import { AgentBadge, ErrorNote, Loading, Meter, Note, PageHeader, PAGE, SMALL, toast, useBusy } from "../../components/ui";
import { Counter, FieldProblem, Section, charCount } from "../../components/forms";
import { PauseSection } from "../../components/PauseDialog";
import { errText, useAct, useRead } from "../../lib/hooks";
import { fmtDate } from "../../lib/format";
import type { AgentInfo } from "../../lib/types";

type View = {
  ipLimit: number; ipWindowSec: number; dailyAnswerLimit: number | null; maxMessageChars: number; limitMessage: string; rateMessage: string;
  defaults: { limitMessage: string; rateMessage: string; maxMessageCharsMax: number };
  todayAnswers: number; blocks: { id: number; kind: string; label: string; createdAt: string }[];
};
const KEYS = ["dailyAnswerLimit", "ipLimit", "ipWindowSec", "maxMessageChars", "limitMessage", "rateMessage"] as const;
type Key = (typeof KEYS)[number];
type Form = Record<Key, string>;
const toForm = (v: View): Form => ({ dailyAnswerLimit: v.dailyAnswerLimit === null ? "" : String(v.dailyAnswerLimit), ipLimit: String(v.ipLimit), ipWindowSec: String(v.ipWindowSec), maxMessageChars: String(v.maxMessageChars), limitMessage: v.limitMessage ?? "", rateMessage: v.rateMessage ?? "" });
const intIn = (s: string, lo: number, hi: number) => (/^\d+$/.test(s) && Number(s) >= lo && Number(s) <= hi ? null : `${lo.toLocaleString("ko-KR")}~${hi.toLocaleString("ko-KR")} 사이의 정수를 입력하세요.`);

export function Guardrails({ agent }: { agent: AgentInfo }) {
  const { data, error } = useRead<View>("guardrail_get", { agentId: agent.id });
  return (
    <div className={PAGE}>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">가드레일<AgentBadge status={agent.status} /></span>} />
      <Note className="mb-4">여기의 설정은 <strong>게시를 기다리지 않고 바로 적용</strong>합니다.</Note>
      <ErrorNote error={error} className="mb-3" />
      {!data && !error && <Loading />}
      {data && (
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          <Limits agent={agent} server={data} />
          <div className="flex min-w-0 flex-col gap-4">
            <Blocks agentId={agent.id} blocks={data.blocks} />
            <PauseSection agent={agent} />
          </div>
        </div>
      )}
    </div>
  );
}

function Limits({ agent, server }: { agent: AgentInfo; server: View }) {
  const act = useAct();
  const [edits, setEdits] = useState<Partial<Form>>({});
  // 저장한 결과를 다시 읽기 전까지 보여 준다
  const [saved, setSaved] = useState<View | null>(null);
  useEffect(() => { setSaved(null); }, [server]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const base = toForm(saved ?? server), form: Form = { ...base, ...edits };
  const changed = KEYS.filter((k) => form[k] !== base[k]);
  const problems: Partial<Record<Key, string | null>> = {
    dailyAnswerLimit: form.dailyAnswerLimit === "" ? null : intIn(form.dailyAnswerLimit, 0, DAILY_LIMIT_MAX),
    ipLimit: intIn(form.ipLimit, IP_RATE_LIMIT_RANGE.min, IP_RATE_LIMIT_RANGE.max),
    ipWindowSec: intIn(form.ipWindowSec, IP_RATE_WINDOW_RANGE.min, IP_RATE_WINDOW_RANGE.max),
    maxMessageChars: intIn(form.maxMessageChars, 1, MAX_MESSAGE_CHARS_MAX),
    limitMessage: charCount(form.limitMessage) > GUARD_MESSAGE_MAX ? `${GUARD_MESSAGE_MAX}자까지입니다.` : null,
    rateMessage: charCount(form.rateMessage) > GUARD_MESSAGE_MAX ? `${GUARD_MESSAGE_MAX}자까지입니다.` : null,
  };
  const invalid = changed.some((k) => problems[k]);
  const set = (k: Key) => (e: { target: { value: string } }) => setEdits((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!changed.length || invalid) return;
    setBusy(true); setError(null);
    const patch: Record<string, unknown> = {};
    for (const k of changed) patch[k] = k === "limitMessage" || k === "rateMessage" ? form[k] : k === "dailyAnswerLimit" && form[k] === "" ? null : Number(form[k]);
    try { setSaved(await act<View>("guardrail_update", { agentId: agent.id, ...patch })); setEdits({}); toast("저장했습니다. 바로 적용됩니다."); }
    catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  const num = (k: Key, label: string, min: number, max: number, help?: string) => (
    <Field>
      <FieldLabel htmlFor={`g-${k}`}>{label}</FieldLabel>
      <Input id={`g-${k}`} type="number" inputMode="numeric" min={min} max={max} value={form[k]} onChange={set(k)} aria-invalid={!!problems[k]} />
      {help && <FieldDescription>{help}</FieldDescription>}
      <FieldProblem message={problems[k]} />
    </Field>
  );
  const message = (k: "limitMessage" | "rateMessage", label: string, fallback: string) => (
    <Field>
      <FieldLabel htmlFor={`g-${k}`}>{label}</FieldLabel>
      <Textarea id={`g-${k}`} rows={2} value={form[k]} placeholder={fallback} onChange={set(k)} aria-invalid={!!problems[k]} />
      <FieldDescription>비우면 흐리게 보이는 기본 문구를 씁니다.</FieldDescription>
      <Counter used={charCount(form[k])} max={GUARD_MESSAGE_MAX} />
      <FieldProblem message={problems[k]} />
    </Field>
  );
  const view = saved ?? server;
  return (
    <Section title="사용 한도">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {num("dailyAnswerLimit", "이 에이전트의 하루 답변 한도", 0, DAILY_LIMIT_MAX, "게시에 필요합니다. 근거 없음으로 끝난 질문과 미리보기 답도 셉니다. 한도에 닿으면 한도 문구를 보입니다. 날짜가 바뀌면(한국 시간) 다시 셉니다.")}
        <Meter label="오늘 답변" used={view.todayAnswers} limit={view.dailyAnswerLimit} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">연속 질문 제한</legend>
          <div className="grid grid-cols-2 gap-2">
            {num("ipWindowSec", "시간(초)", IP_RATE_WINDOW_RANGE.min, IP_RATE_WINDOW_RANGE.max)}
            {num("ipLimit", "그 시간 안의 질문 수", IP_RATE_LIMIT_RANGE.min, IP_RATE_LIMIT_RANGE.max)}
          </div>
          <p className={SMALL}>같은 IP와 같은 사람에게 따로 적용합니다. 미리보기에는 적용하지 않습니다.</p>
        </fieldset>
        {num("maxMessageChars", "질문 한 번의 글자 수", 1, MAX_MESSAGE_CHARS_MAX)}
        {message("limitMessage", "한도에 걸렸을 때 문구", view.defaults.limitMessage)}
        {message("rateMessage", "질문이 너무 잦을 때 문구", view.defaults.rateMessage)}
        <ErrorNote error={error} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy || !changed.length || invalid}>저장 (바로 적용)</Button>
          {changed.length > 0 && <Button type="button" variant="ghost" onClick={() => { setEdits({}); setError(null); }}>되돌리기</Button>}
        </div>
      </form>
    </Section>
  );
}

function Blocks({ agentId, blocks }: { agentId: number; blocks: View["blocks"] }) {
  const act = useAct();
  const [busy, wrap] = useBusy();
  return (
    <Section title="차단" description="사람이나 IP는 대화 화면에서 차단합니다. IP 주소는 보이지 않습니다.">
      {!blocks.length && <p className={SMALL}>차단한 대상이 없습니다.</p>}
      {blocks.length > 0 && (
        <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border">
          {blocks.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0 text-sm"><div className="break-words">{b.label}</div><div className={SMALL}>{fmtDate(b.createdAt)} 차단</div></div>
              <Button variant="outline" size="sm" disabled={busy} aria-label={`${b.label} 차단 풀기`} onClick={() => void wrap(() => act("block_remove", { agentId, blockId: b.id }), "차단을 풀었습니다.")}>풀기</Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
