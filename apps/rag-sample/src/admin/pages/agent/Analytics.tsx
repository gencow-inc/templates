/** 분석: 이 에이전트 / 모든 에이전트, 기간, 앞 기간과의 비교, 날짜별 막대와 표, 물은 사람, 고칠 것. 미리보기는 뺀다 */
import { ArrowRight } from "lucide-react";
import { ANALYTICS_RANGES } from "../../../../gencow/constants";
import { AgentBadge, EmptyState, ErrorNote, LinkButton, Loading, PageHeader, PAGE, SMALL, Stat, Note, A, LINK } from "../../components/ui";
import { Section, Segmented } from "../../components/forms";
import { DailyBars, type Day } from "../../components/DailyBars";
import { query, setQuery, useRead } from "../../lib/hooks";
import { fmtNum } from "../../lib/format";
import { agentPath } from "../../routes";
import type { AgentInfo } from "../../lib/types";

type Tiles = Record<"conversations" | "visitorMessages" | "answers" | "noBasis" | "up" | "down", number>;
type Report = {
  limited: number;
  range: number; from: string; to: string; current: Tiles; previous: Tiles;
  daily: { date: string; answered: number; noBasis: number }[]; who: { guest: number; user: number }; fix: { noBasis: number; down: number };
};
const RANGE_LABEL: Record<number, string> = { 7: "7일", 30: "30일", 90: "90일", 365: "1년" };

/** 앞 기간이 0이면 변화율을 보이지 않는다 */
function change(now: number, before: number): string | null {
  if (!before) return null;
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? "앞 기간과 같음" : `앞 기간보다 ${Math.abs(pct).toLocaleString("ko-KR")}% ${pct > 0 ? "늘음" : "줄음"}`;
}

export function Analytics({ agent, loc }: { agent: AgentInfo; loc: string }) {
  const q = query(loc), all = q.get("scope") === "all";
  const range = (ANALYTICS_RANGES as readonly number[]).includes(Number(q.get("range"))) ? Number(q.get("range")) : 7;
  const { data, error } = useRead<Report>("analytics_get", { agentId: all ? null : agent.id, range });
  const c = data?.current, p = data?.previous;
  const empty = !!c && !c.conversations;
  const tile = (label: string, key: keyof Tiles, extra?: string | null) => (
    <Stat label={label} value={!c || empty ? "—" : fmtNum(c[key])} sub={!empty && c && p ? [extra, change(c[key], p[key])].filter(Boolean).join(" · ") || undefined : undefined} />
  );
  const fixLink = (extra: string) => `${agentPath(agent.id, "conversations")}?from=${data!.from}&to=${data!.to}&${extra}`;
  return (
    <div className={PAGE}>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">분석<AgentBadge status={agent.status} /></span>}
        sub={data ? `${data.from} ~ ${data.to} (한국 시간) · 미리보기는 뺍니다` : "미리보기는 뺍니다"}
        actions={<>
          <Segmented label="볼 에이전트" value={all ? "all" : "one"} options={[{ value: "one", label: "이 에이전트" }, { value: "all", label: "모든 에이전트" }]} onChange={(v) => setQuery({ scope: v === "all" ? "all" : null }, false)} />
          <Segmented label="기간" value={String(range)} options={ANALYTICS_RANGES.map((r) => ({ value: String(r), label: RANGE_LABEL[r] }))} onChange={(v) => setQuery({ range: v === "7" ? null : v }, false)} />
        </>} />
      <ErrorNote error={error} className="mb-3" />
      {!data && !error && <Loading />}
      {data && c && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {tile("대화", "conversations")}
            {tile("질문", "visitorMessages")}
            {tile("AI 답변", "answers")}
            {tile("근거 없음", "noBasis", c.answers ? `답의 ${Math.round((c.noBasis / c.answers) * 100)}%` : null)}
            {tile("도움 됨 (👍)", "up")}
            {tile("도움 안 됨 (👎)", "down")}
          </div>
          {data.limited > 0 && <Note tone="warning">이 기간에 하루 한도나 연속 질문 제한에 걸린 요청이 {fmtNum(data.limited)}건 있습니다. 한도에 닿은 미리보기도 섞일 수 있습니다. <A to={agentPath(agent.id, "guardrails")} className={LINK}>가드레일에서 보기</A></Note>}
          <p className={SMALL}>대화에서 세는 수는 지금 남아 있는 대화로 셉니다. 대화를 지우거나 보관 기간이 지나면 지난 기간의 수가 줄 수 있습니다. 평가는 남긴 답만 셉니다.</p>
          {empty ? <EmptyState title="이 기간에는 자료가 없습니다">검색 화면에서 대화가 생기면 여기에 보입니다.</EmptyState> : (
            <>
              <Section title="날짜별 답변">
                <DailyBars label="날짜별 근거 있음과 근거 없음 답변 수" days={data.daily as unknown as Day[]} series={[{ key: "answered", label: "근거 있음", className: "bg-primary" }, { key: "noBasis", label: "근거 없음", className: "bg-input" }]} />
              </Section>
              <div className="grid gap-4 md:grid-cols-2 md:items-start">
                <Section title="물은 사람">
                  <dl className="flex flex-col gap-2">{([["게스트", data.who.guest], ["로그인한 사용자", data.who.user]] as const).map(([k, n]) => <div key={k} className="flex justify-between gap-2"><dt>{k} 대화</dt><dd className="font-semibold tabular-nums">{fmtNum(n)}</dd></div>)}</dl>
                </Section>
                <Section title="고칠 것" description={all ? "에이전트 하나를 고르면 해당 대화로 갈 수 있습니다." : "대화에서 답을 열어 \"답 고치기\"를 하면 줄어듭니다."}>
                  {([["근거 없음인데 고치지 않은 답", data.fix.noBasis, "fix=no_basis"], ["도움 안 됨(👎)인데 고치지 않은 답", data.fix.down, "fix=down"]] as const).map(([label, n, extra]) => (
                    <div key={extra} className="flex flex-wrap items-center justify-between gap-2">
                      <span>{label}</span>
                      <span className="flex items-center gap-2"><span className="font-semibold tabular-nums">{fmtNum(n)}</span>{!all && n > 0 && <LinkButton size="sm" to={fixLink(extra)}><span>대화에서 보기<span className="sr-only">: {label}</span></span><ArrowRight aria-hidden="true" /></LinkButton>}</span>
                    </div>
                  ))}
                </Section>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
