/** 앱 설정: 게스트 검색, 이름, 앱 전체 하루 한도, 보관 기간, 에이전트당 글자 상한 */
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { AGENT_CHAR_LIMIT_MAX, AGENT_CHAR_LIMIT_MIN, DAILY_LIMIT_MAX, ORG_NAME_MAX, RETENTION_DAYS_MAX } from "../../../gencow/constants";
import { ErrorNote, Loading, Note, toast, useBusy } from "./ui";
import { FieldProblem, Section, SwitchRow } from "./forms";
import { errText, useAct, useRead } from "../lib/hooks";
import { fmtNum } from "../lib/format";

type Config = { orgName: string; guestEnabled: boolean; dailyAnswerLimit: number | null; retentionDays: number | null; agentCharLimit: number | null; agentCharDefault: number; todayAnswers: number };
type Form = { orgName: string; dailyAnswerLimit: string; retentionDays: string; agentCharLimit: string };
const toForm = (c: Config): Form => ({ orgName: c.orgName, dailyAnswerLimit: c.dailyAnswerLimit?.toString() ?? "", retentionDays: c.retentionDays?.toString() ?? "", agentCharLimit: c.agentCharLimit?.toString() ?? "" });
const optionalInt = (s: string, lo: number, hi: number) => (s === "" || (/^\d+$/.test(s) && Number(s) >= lo && Number(s) <= hi) ? null : `${lo.toLocaleString("ko-KR")}~${hi.toLocaleString("ko-KR")} 사이의 정수를 입력하거나 비우세요.`);

export function AppSettings() {
  const { data, error } = useRead<Config>("settings_get");
  if (!data) return error ? <ErrorNote error={error} /> : <Loading />;
  return <div className="flex flex-col gap-4"><GuestSwitch enabled={data.guestEnabled} /><SettingsForm server={data} /></div>;
}

function GuestSwitch({ enabled }: { enabled: boolean }) {
  const act = useAct();
  const [busy, wrap] = useBusy();
  return (
    <Section title="게스트 검색">
      <SwitchRow label="로그인하지 않은 사람도 검색할 수 있음" checked={enabled} disabled={busy}
        description="끄면 바로 로그인한 사용자만 질문할 수 있습니다. 지난 게스트 대화는 남습니다."
        onChange={(v) => void wrap(() => act("settings_update", { guestEnabled: v }), v ? "게스트 검색을 켰습니다." : "게스트 검색을 껐습니다.")} />
    </Section>
  );
}

function SettingsForm({ server }: { server: Config }) {
  const act = useAct();
  const [edits, setEdits] = useState<Partial<Form>>({});
  const [saved, setSaved] = useState<Config | null>(null);
  useEffect(() => { setSaved(null); }, [server]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [confirm, setConfirm] = useState(false);
  const config = saved ?? server, base = toForm(config), form = { ...base, ...edits };
  const changed = (Object.keys(base) as (keyof Form)[]).filter((k) => form[k] !== base[k]);
  const problems: Partial<Record<keyof Form, string | null>> = {
    dailyAnswerLimit: optionalInt(form.dailyAnswerLimit, 0, DAILY_LIMIT_MAX), retentionDays: optionalInt(form.retentionDays, 1, RETENTION_DAYS_MAX), agentCharLimit: optionalInt(form.agentCharLimit, AGENT_CHAR_LIMIT_MIN, AGENT_CHAR_LIMIT_MAX),
  };
  const invalid = changed.some((k) => problems[k]);
  // 보관 기간을 새로 정하거나 줄이면 지난 대화가 지워진다
  const shortens = changed.includes("retentionDays") && form.retentionDays !== "" && (config.retentionDays === null || Number(form.retentionDays) < config.retentionDays);
  useEffect(() => { setConfirm(false); }, [form.retentionDays]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!changed.length || invalid) return;
    if (shortens && !confirm) return setConfirm(true);
    setBusy(true); setError(null);
    const patch: Record<string, unknown> = {};
    for (const k of changed) patch[k] = k === "orgName" ? form[k] : form[k] === "" ? null : Number(form[k]);
    try { setSaved(await act<Config>("settings_update", patch)); setEdits({}); setConfirm(false); toast("저장했습니다. 바로 적용됩니다."); }
    catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  const field = (k: keyof Form, label: string, help: string, props: React.ComponentProps<typeof Input>) => (
    <Field>
      <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
      <Input id={`s-${k}`} {...props} value={form[k]} onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} aria-invalid={!!problems[k]} />
      <FieldDescription>{help}</FieldDescription>
      <FieldProblem message={problems[k]} />
    </Field>
  );
  const num = { type: "number", inputMode: "numeric" as const };
  return (
    <Section title="설정" description="저장하면 바로 적용합니다.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <div className="grid gap-4 md:grid-cols-2">
          {field("orgName", "이름", "검색 화면과 관리 화면의 왼쪽 위에 보입니다.", { maxLength: ORG_NAME_MAX })}
          {field("dailyAnswerLimit", "앱 전체 하루 답변 한도", `비우면 AI를 부르지 않습니다. 오늘 ${fmtNum(config.todayAnswers)}번 답했습니다.`, { ...num, min: 0, max: DAILY_LIMIT_MAX })}
          {field("retentionDays", "대화 보관 기간(일)", "비우면 지우지 않습니다. 지난 대화는 하루에 한 번 정리합니다.", { ...num, min: 1, max: RETENTION_DAYS_MAX })}
          {field("agentCharLimit", "에이전트당 읽은 글자 상한", `비우면 기본값 ${fmtNum(config.agentCharDefault)}자입니다. 이미 넘은 자료는 그대로 둡니다.`, { ...num, min: AGENT_CHAR_LIMIT_MIN, max: AGENT_CHAR_LIMIT_MAX })}
        </div>
        {confirm && <Note tone="warning" role="alert">보관 기간보다 오래된 대화는 다음 정리 때 지워지고 되돌릴 수 없습니다. 맞으면 한 번 더 저장을 누르세요.</Note>}
        <ErrorNote error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !changed.length || invalid}>{confirm ? "확인하고 저장 (바로 적용)" : "저장 (바로 적용)"}</Button>
          {changed.length > 0 && <Button type="button" variant="ghost" onClick={() => { setEdits({}); setError(null); setConfirm(false); }}>되돌리기</Button>}
        </div>
      </form>
    </Section>
  );
}
