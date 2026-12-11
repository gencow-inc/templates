/** 사용량: 기간, 날짜별 답 수, 에이전트별 표, 오늘의 앱 한도. 크레딧이나 원으로 바꾸어 보이지 않는다 */
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DAY_TZ, SEARCH_RANGE_MAX_DAYS } from "../../../gencow/constants";
import { A, ErrorNote, LINK, Loading, Meter, Note, PageHeader, PAGE, SMALL, Stat } from "../components/ui";
import { FieldProblem, Section, Segmented } from "../components/forms";
import { DailyBars, type Day } from "../components/DailyBars";
import { query, setQuery, useRead } from "../lib/hooks";
import { fmtNum } from "../lib/format";
import { PATHS, agentPath } from "../routes";
import type { Me } from "../lib/me";

type Counts = { answers: number; noBasis: number; limited: number; inputTokens: number; outputTokens: number };
type Usage_ = { from: string; to: string; days: ({ date: string } & Counts)[]; total: Counts; agents: ({ agentId: number; name: string; deleted: boolean } & Counts)[]; today: { answers: number; limit: number | null }; aiPausedReason: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: DAY_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function rangeOf(period: string, from: string, to: string): { from: string; to: string; problem: string | null } {
  const now = today(), first = `${now.slice(0, 8)}01`;
  if (period === "last") { const end = shift(first, -1); return { from: `${end.slice(0, 8)}01`, to: end, problem: null }; }
  if (period !== "custom") return { from: first, to: now, problem: null };
  const a = DAY.test(from) ? from : first, b = DAY.test(to) ? to : now;
  const days = Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
  const problem = days < 1 ? "시작일이 끝나는 날보다 늦습니다." : days > SEARCH_RANGE_MAX_DAYS ? `기간은 ${SEARCH_RANGE_MAX_DAYS}일까지입니다.` : null;
  return { from: a, to: b, problem };
}

export function Usage({ me, loc }: { me: Me; loc: string }) {
  const q = query(loc), period = ["last", "custom"].includes(q.get("period") ?? "") ? q.get("period")! : "this";
  const r = rangeOf(period, q.get("from") ?? "", q.get("to") ?? "");
  const { data, error } = useRead<Usage_>("usage_get", { from: r.from, to: r.to }, { skip: !!r.problem });
  const t = data?.total;
  return (
    <div className={PAGE}>
      <PageHeader title="사용량" sub={`${r.from} ~ ${r.to} (한국 시간)`}
        actions={<Segmented label="기간" value={period} options={[{ value: "this", label: "이번 달" }, { value: "last", label: "지난달" }, { value: "custom", label: "직접 고르기" }]}
          onChange={(v) => setQuery(v === "custom" ? { period: v, from: r.from, to: r.to } : { period: v === "this" ? null : v, from: null, to: null }, false)} />} />
      {period === "custom" && (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <Field className="w-40"><FieldLabel htmlFor="usage-from">시작일</FieldLabel><Input id="usage-from" type="date" max={today()} value={r.from} onChange={(e) => setQuery({ from: e.target.value })} /></Field>
          <Field className="w-40"><FieldLabel htmlFor="usage-to">끝나는 날</FieldLabel><Input id="usage-to" type="date" max={today()} value={r.to} onChange={(e) => setQuery({ to: e.target.value })} /></Field>
          <FieldProblem message={r.problem} />
        </div>
      )}
      <Note className="mb-4">AI 비용은 이 앱을 배포한 Gencow 계정의 크레딧에서 나갑니다. 남은 크레딧은 이 앱에서 읽을 수 없으니 Gencow에서 확인하세요. 원이나 크레딧으로 바꾸어 보이지 않습니다.</Note>
      {data?.aiPausedReason === "credit" && me.aiPausedReason !== "credit" && <Note tone="danger" role="alert" className="mb-4">AI 크레딧이 부족해 답변이 멈췄습니다. 크레딧을 추가하면 다음 답이 성공할 때 이 알림이 사라집니다.</Note>}
      <ErrorNote error={error} className="mb-3" />
      {!data && !error && !r.problem && <Loading />}
      {data && t && (
        <div className="flex flex-col gap-4">
          <Section title="앱 전체의 오늘 답변">
            <Meter label="오늘 답변" used={data.today.answers} limit={data.today.limit} />
            {data.today.limit === null && <Note tone="warning">앱 전체 하루 한도가 정해지지 않아 AI를 부르지 않습니다. <A to={PATHS.settings} className={LINK}>설정에서 정하기</A></Note>}
          </Section>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="답변 (미리보기 포함)" value={fmtNum(t.answers)} /><Stat label="근거 없음" value={fmtNum(t.noBasis)} /><Stat label="한도·속도 제한에 걸림" value={fmtNum(t.limited)} />
            <Stat label="입력 토큰" value={fmtNum(t.inputTokens)} /><Stat label="출력 토큰" value={fmtNum(t.outputTokens)} />
          </div>
          <Section title="날짜별 답변"><DailyBars label="날짜별 답변 수" days={data.days as unknown as Day[]} series={[{ key: "answers", label: "답변", className: "bg-primary" }]} /></Section>
          <Section title="에이전트별">
            {!data.agents.length ? <p className={SMALL}>이 기간의 사용 기록이 없습니다.</p> : (
              <div tabIndex={0} role="region" aria-label="에이전트별 사용량 표" className="min-w-0">
                <Table>
                  <TableHeader><TableRow><TableHead>에이전트</TableHead><TableHead className="text-right">답변 (미리보기 포함)</TableHead><TableHead className="text-right">근거 없음</TableHead><TableHead className="text-right">한도·속도 제한에 걸림</TableHead><TableHead className="text-right">입력 토큰</TableHead><TableHead className="text-right">출력 토큰</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.agents.map((a) => (
                      <TableRow key={a.agentId}>
                        <TableCell className="max-w-56 font-medium break-words whitespace-normal">{a.deleted ? a.name : <A to={agentPath(a.agentId)} className={LINK}>{a.name}</A>}</TableCell>
                        <Numbers v={a} />
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter><TableRow><TableCell>합계</TableCell><Numbers v={t} /></TableRow></TableFooter>
                </Table>
              </div>
            )}
            <p className={SMALL}>토큰은 답을 만들 때의 값입니다. 임베딩과 재순위 비용은 들어 있지 않습니다. 지운 에이전트는 "(삭제됨)"으로 남습니다.</p>
          </Section>
        </div>
      )}
    </div>
  );
}

const Numbers = ({ v }: { v: Counts }) => <>{[v.answers, v.noBasis, v.limited, v.inputTokens, v.outputTokens].map((n, i) => <TableCell key={i} className="text-right tabular-nums">{fmtNum(n)}</TableCell>)}</>;
