/**
 * gencow/actions/analytics.ts — 분석과 사용량. 지연 없이 지금 DB를 읽는다. 분석에서 미리보기는 뺀다.
 * 대화에서 세는 수는 지금 남은 대화에서 세므로 삭제·보관 정리로 과거 수가 줄 수 있다. 사용량은 usage_daily라 남지만 미리보기가 섞여 있다.
 */
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { agents, settings, usageDaily } from "../schema";
import { ANALYTICS_RANGES, DAY_TZ } from "../constants";
import { invalid } from "../lib/errors";
import { addDays, dayIn, dayStartUtc } from "../lib/pure";
import { APP_ROW, today } from "../lib/quota";
import { teamAgent } from "../lib/data/team";
import type { Ctx } from "../lib/types";
import { dayRange } from "./conversations";
import { S, defineAction } from "./lib";

const rowsOf = <T,>(r: any): T[] => (r?.rows ?? r) as T[];

type Window = { since: Date; until: Date };
/** 대화 = 기간에 시작했고 방문자 글이 하나 이상. 미리보기는 뺀다. 지운 에이전트는 뺀다 */
const convFilter = (agentId: number | null, w: Window) => sql`c.channel = 'chat' and c.started_at >= ${w.since.toISOString()}::timestamp and c.started_at < ${w.until.toISOString()}::timestamp
  and exists (select 1 from messages v where v.conversation_id = c.id and v.role = 'visitor')
  and c.agent_id in (select a.id from agents a where a.deleted_at is null) ${agentId ? sql`and c.agent_id = ${agentId}` : sql``}`;

async function tiles(ctx: Ctx, agentId: number | null, w: Window) {
  const [m] = rowsOf<any>(await ctx.db.execute(sql`
    select count(distinct c.id)::int as conversations,
      count(*) filter (where m.role = 'visitor')::int as "visitorMessages",
      count(*) filter (where m.role = 'assistant' and m.state in ('answered','no_basis'))::int as answers,
      count(*) filter (where m.role = 'assistant' and m.state = 'no_basis')::int as "noBasis",
      count(*) filter (where m.feedback = 'up')::int as up,
      count(*) filter (where m.feedback = 'down')::int as down
    from conversations c join messages m on m.conversation_id = c.id where ${convFilter(agentId, w)}`));
  return m as Record<"conversations" | "visitorMessages" | "answers" | "noBasis" | "up" | "down", number>;
}

defineAction({
  name: "analytics_get", kind: "read", verb: "analytics.read", input: S.obj({ agentId: S.nul(S.int()), range: S.int() }, ["agentId", "range"]),
  async handler(ctx, actor, i: { agentId: number | null; range: number }) {
    if (!(ANALYTICS_RANGES as readonly number[]).includes(i.range)) throw invalid("기간이 올바르지 않습니다.");
    const agentId = i.agentId ? (await teamAgent(ctx, actor, i.agentId, "analytics.read")).id : null;
    const to = dayIn(DAY_TZ), from = addDays(to, -(i.range - 1));
    const w = { since: dayStartUtc(DAY_TZ, from), until: dayStartUtc(DAY_TZ, addDays(to, 1)) };
    const prev = { since: dayStartUtc(DAY_TZ, addDays(from, -i.range)), until: w.since };
    const [current, previous] = [await tiles(ctx, agentId, w), await tiles(ctx, agentId, prev)];
    const daily = rowsOf<{ day: string; answered: number; noBasis: number }>(await ctx.db.execute(sql`
      select to_char((m.created_at at time zone 'UTC') at time zone ${sql.raw(`'${DAY_TZ}'`)}, 'YYYY-MM-DD') as day,
        count(*) filter (where m.state = 'answered')::int as answered, count(*) filter (where m.state = 'no_basis')::int as "noBasis"
      from conversations c join messages m on m.conversation_id = c.id where ${convFilter(agentId, w)} and m.role = 'assistant' group by 1`));
    const byDay = new Map(daily.map((d) => [d.day, d]));
    const [who] = rowsOf<{ guest: number; user: number }>(await ctx.db.execute(sql`select count(*) filter (where c.visitor_id is not null)::int as guest, count(*) filter (where c.user_id is not null)::int as "user" from conversations c where ${convFilter(agentId, w)}`));
    const [fix] = rowsOf<any>(await ctx.db.execute(sql`
      select count(*) filter (where m.state = 'no_basis' and m.revised_source_id is null)::int as "noBasis",
        count(*) filter (where m.feedback = 'down' and m.revised_source_id is null)::int as down
      from conversations c join messages m on m.conversation_id = c.id where ${convFilter(agentId, w)} and m.role = 'assistant'`));
    // 한도·속도 제한에 걸린 수는 usage_daily에만 있다(한도에 닿은 미리보기도 섞인다)
    const lim = await ctx.db.select({ n: sql<number>`coalesce(sum(${usageDaily.limited}), 0)::int` }).from(usageDaily).where(and(eq(usageDaily.agentId, agentId ?? APP_ROW), gte(usageDaily.date, from), lte(usageDaily.date, to)));
    const list = await ctx.db.select({ id: agents.id, name: agents.name }).from(agents).where(sql`${agents.deletedAt} is null`).orderBy(asc(agents.id));
    return {
      range: i.range, from, to, current, previous,
      daily: Array.from({ length: i.range }, (_, n) => { const day = addDays(from, n); const d = byDay.get(day); return { date: day, answered: Number(d?.answered ?? 0), noBasis: Number(d?.noBasis ?? 0) }; }),
      who: { guest: Number(who?.guest ?? 0), user: Number(who?.user ?? 0) },
      fix, limited: Number(lim[0]?.n ?? 0), agents: list,
    };
  },
});

defineAction({
  name: "usage_get", kind: "read", verb: "analytics.read", input: S.obj({ from: S.str({ maxLength: 10 }), to: S.str({ maxLength: 10 }), agentId: S.int() }, ["from", "to"]),
  async handler(ctx, _actor, i: { from: string; to: string; agentId?: number }) {
    const r = dayRange(i.from, i.to);
    const rows = await ctx.db.select().from(usageDaily).where(and(gte(usageDaily.date, r.from), lte(usageDaily.date, r.to)));
    const KEYS = ["answers", "noBasis", "limited", "inputTokens", "outputTokens"] as const;
    const zero = () => ({ answers: 0, noBasis: 0, limited: 0, inputTokens: 0, outputTokens: 0 });
    const add = (to: ReturnType<typeof zero>, from: any) => { for (const k of KEYS) to[k] += from[k]; return to; };
    const days = Array.from({ length: r.days }, (_, n) => {
      const date = addDays(r.from, n);
      return { date, ...rows.filter((x: any) => x.date === date && x.agentId === (i.agentId ?? APP_ROW)).reduce(add, zero()) };
    });
    // 지운 에이전트도 이름이 남는다
    const names = await ctx.db.select({ id: agents.id, name: agents.name, deletedAt: agents.deletedAt }).from(agents);
    const per = new Map<number, ReturnType<typeof zero>>();
    for (const x of rows) if (x.agentId !== APP_ROW) per.set(x.agentId, add(per.get(x.agentId) ?? zero(), x));
    const [s] = await ctx.db.select().from(settings).where(eq(settings.id, 1)).limit(1);
    const [t] = await ctx.db.select().from(usageDaily).where(and(eq(usageDaily.agentId, APP_ROW), eq(usageDaily.date, today()))).limit(1);
    return {
      from: r.from, to: r.to, days, total: days.reduce(add, zero()),
      agents: [...per.entries()].map(([id, v]) => { const a = names.find((n: any) => n.id === id); return { agentId: id, name: a ? (a.deletedAt ? `(삭제됨) ${a.name}` : a.name) : "(삭제됨)", deleted: !a || !!a.deletedAt, ...v }; }).sort((a, b) => b.answers - a.answers),
      today: { answers: t?.answers ?? 0, limit: s?.dailyAnswerLimit ?? null }, aiPausedReason: s?.aiPausedReason ?? null,
    };
  },
});
