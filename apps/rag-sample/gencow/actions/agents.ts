/**
 * gencow/actions/agents.ts — 에이전트 목록, 만들기, 설정, 그룹, 복제, 삭제.
 */
import { and, count, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { agentGuardrails, agents, conversations, messages, sources, usageDaily } from "../schema";
import { TITLE_MAX, JOB_TEXT_MAX } from "../constants";
import { AppError, invalid } from "../lib/errors";
import { audit } from "../lib/audit";
import { TEMPLATES, configChanges, deepMerge, defaultConfig, readConfig, validateConfig } from "../lib/config";
import { cleanName, rand } from "../lib/pure";
import { agentSourceLabel, agentSourceStatus } from "../lib/agent-status";
import { enqueueJob } from "../lib/jobs";
import { APP_ROW, today } from "../lib/quota";
import { appSettings, guardrailRow, teamAgent } from "../lib/data/team";
import { auditActor, type Ctx } from "../lib/types";
import { S, defineAction } from "./lib";

export const newPublicId = () => "a_" + rand(16);
function agentName(name: string): string {
  const n = cleanName(name);
  if (!n) throw invalid("이름을 입력하세요.");
  if ([...n].length > TITLE_MAX) throw invalid(`이름은 ${TITLE_MAX}자까지입니다.`);
  return n;
}
const groupValue = (g: string | null | undefined) => { const n = cleanName(g ?? ""); if ([...n].length > TITLE_MAX) throw invalid(`그룹 이름은 ${TITLE_MAX}자까지입니다.`); return n || null; };

/** 자료 상태, 글자 수, 조각 수 */
export async function knowledgeSummary(ctx: Ctx, agentIds: number[]) {
  const out = new Map<number, { sources: { status: string; enabled: boolean; type: string; charCount: number }[]; chunks: number }>(agentIds.map((id) => [id, { sources: [], chunks: 0 }]));
  if (!agentIds.length) return out;
  const rows = await ctx.db.select({ agentId: sources.agentId, status: sources.status, enabled: sources.enabled, type: sources.type, charCount: sources.charCount }).from(sources).where(inArray(sources.agentId, agentIds));
  for (const r of rows) out.get(r.agentId)!.sources.push(r);
  const counts = await ctx.db.execute(sql`select c.agent_id as "agentId", count(*)::int as n from chunks c join documents d on d.id = c.document_id join sources s on s.id = d.source_id
    where c.agent_id in (${sql.join(agentIds.map((id) => sql`${id}`), sql`, `)}) and d.enabled and s.enabled group by c.agent_id`);
  for (const r of ((counts as any).rows ?? counts) as { agentId: number; n: number }[]) { const e = out.get(Number(r.agentId)); if (e) e.chunks = Number(r.n); }
  return out;
}
export const learningStatus = (k: { sources: { status: string; enabled: boolean }[]; chunks: number }) => {
  const status = agentSourceStatus(k.sources);
  return { status, label: agentSourceLabel(status, k.chunks > 0) };
};

defineAction({
  name: "agent_list", kind: "read", verb: "agent.read", input: S.obj(),
  async handler(ctx) {
    const rows = await ctx.db.select().from(agents).where(isNull(agents.deletedAt)).orderBy(agents.id);
    const ids: number[] = rows.map((r: any) => r.id);
    const know = await knowledgeSummary(ctx, ids);
    const since = new Date(Date.now() - 7 * 86_400_000);
    const group = async (q: Promise<any[]>) => new Map<number, number>((await q).map((r) => [r.agentId, Number(r.n)]));
    const none = new Map<number, number>();
    const [convs, noBasis] = ids.length ? await Promise.all([
      group(ctx.db.select({ agentId: conversations.agentId, n: count() }).from(conversations).where(and(inArray(conversations.agentId, ids), ne(conversations.channel, "preview"), gte(conversations.startedAt, since))).groupBy(conversations.agentId)),
      group(ctx.db.select({ agentId: messages.agentId, n: count() }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(inArray(messages.agentId, ids), ne(conversations.channel, "preview"), eq(messages.state, "no_basis"), gte(messages.createdAt, since))).groupBy(messages.agentId)),
    ]) : [none, none];
    const s = await appSettings(ctx);
    const [use] = await ctx.db.select().from(usageDaily).where(and(eq(usageDaily.agentId, APP_ROW), eq(usageDaily.date, today()))).limit(1);
    return {
      items: rows.map((a: any) => {
        const k = know.get(a.id)!;
        return {
          id: a.id, name: a.name, groupName: a.groupName, status: a.status, learning: learningStatus(k), sourceCount: k.sources.length,
          recent: { conversations: convs.get(a.id) ?? 0, noBasis: noBasis.get(a.id) ?? 0 },
          unpublishedChanges: a.publishedConfig ? configChanges(a.publishedConfig, a.draftConfig).length : 0, createdAt: a.createdAt.toISOString(),
        };
      }),
      today: { answers: use?.answers ?? 0, limit: s?.dailyAnswerLimit ?? null },
    };
  },
});

async function insertAgent(tx: any, v: { name: string; groupName?: string | null; config: unknown; userId: string; guardrails?: Record<string, unknown> }) {
  const [a] = await tx.insert(agents).values({ publicId: newPublicId(), name: v.name, groupName: v.groupName ?? null, draftConfig: v.config, createdBy: v.userId }).returning({ id: agents.id });
  await tx.insert(agentGuardrails).values({ ...(v.guardrails ?? {}), agentId: a.id });
  return a.id as number;
}

defineAction({
  name: "agent_create", kind: "write", verb: "agent.write", input: S.obj({ name: S.str({ maxLength: 400 }), template: S.enm(TEMPLATES), job: S.str({ maxLength: JOB_TEXT_MAX }) }, ["name", "template"]),
  async handler(ctx, actor, i: { name: string; template: (typeof TEMPLATES)[number]; job?: string }) {
    const name = agentName(i.name);
    const agentId = await ctx.db.transaction(async (tx: any) => {
      const id = await insertAgent(tx, { name, config: defaultConfig({ template: i.template, job: i.job }), userId: actor.userId });
      await audit(tx, auditActor(actor), "agent.create", { agentId: id });
      return id;
    });
    return { agentId };
  },
});

defineAction({
  name: "agent_get", kind: "read", verb: "agent.read", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    const k = (await knowledgeSummary(ctx, [id])).get(id)!;
    const [last] = await ctx.db.select({ at: sql<Date | null>`max(${conversations.lastMessageAt})` }).from(conversations).where(and(eq(conversations.agentId, id), ne(conversations.channel, "preview")));
    const g = await guardrailRow(ctx, id);
    const s = await appSettings(ctx);
    const [use] = await ctx.db.select().from(usageDaily).where(and(eq(usageDaily.agentId, id), eq(usageDaily.date, today()))).limit(1);
    const byType: Record<string, number> = {};
    for (const x of k.sources) byType[x.type] = (byType[x.type] ?? 0) + 1;
    return {
      id: agent.id, name: agent.name, groupName: agent.groupName, publicId: agent.publicId, status: agent.status,
      draftConfig: readConfig(agent.draftConfig), draftRev: agent.draftRev, publishedConfig: agent.publishedConfig ? readConfig(agent.publishedConfig) : null,
      publishedAt: agent.publishedAt?.toISOString() ?? null, changes: agent.publishedConfig ? configChanges(agent.publishedConfig, agent.draftConfig).map((c) => c.label) : [],
      learning: learningStatus(k), stats: { chars: k.sources.reduce((n, x) => n + x.charCount, 0), chunks: k.chunks, sources: k.sources.length, byType },
      createdAt: agent.createdAt.toISOString(), lastConversationAt: last?.at ? new Date(last.at).toISOString() : null,
      limits: { maxMessageChars: g.maxMessageChars, agentDaily: g.dailyAnswerLimit, appDaily: s?.dailyAnswerLimit ?? null, agentToday: use?.answers ?? 0 },
      aiPausedReason: s?.aiPausedReason ?? null,
    };
  },
});

defineAction({
  name: "agent_update_draft", kind: "write", verb: "agent.write", input: S.obj({ agentId: S.int(), baseRev: S.int(), patch: S.obj() }, ["agentId", "baseRev", "patch"]),
  async handler(ctx, actor, i: { agentId: number; baseRev: number; patch: Record<string, unknown> }) {
    const { id, agent } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    const stale = (rev: number) => new AppError("STALE_DRAFT", undefined, { draftRev: rev });
    if (agent.draftRev !== i.baseRev) throw stale(agent.draftRev);
    const next = deepMerge(readConfig(agent.draftConfig), i.patch);
    const errors = validateConfig(next);
    if (errors.length) throw invalid(errors[0].message, { fields: errors.slice(0, 20) });
    const [r] = await ctx.db.update(agents).set({ draftConfig: next, draftRev: i.baseRev + 1, updatedAt: new Date() }).where(and(eq(agents.id, id), eq(agents.draftRev, i.baseRev))).returning({ draftRev: agents.draftRev });
    if (!r) throw stale((await ctx.db.select({ r: agents.draftRev }).from(agents).where(eq(agents.id, id)))[0]?.r ?? 0);
    return { draftRev: r.draftRev };
  },
});

defineAction({
  name: "agent_rename", kind: "write", verb: "agent.write", input: S.obj({ agentId: S.int(), name: S.str({ maxLength: 400 }) }, ["agentId", "name"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    await ctx.db.update(agents).set({ name: agentName(i.name), updatedAt: new Date() }).where(eq(agents.id, id));
    return { ok: true };
  },
});
defineAction({
  name: "agent_set_group", kind: "write", verb: "agent.write", input: S.obj({ agentId: S.int(), group: S.nul(S.str({ maxLength: 400 })) }, ["agentId", "group"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    await ctx.db.update(agents).set({ groupName: groupValue(i.group), updatedAt: new Date() }).where(eq(agents.id, id));
    return { ok: true };
  },
});
defineAction({
  name: "agent_group_rename", kind: "write", verb: "agent.write", input: S.obj({ from: S.str({ maxLength: 400 }), to: S.str({ maxLength: 400 }) }, ["from", "to"]),
  async handler(ctx, _actor, i) {
    const to = groupValue(i.to);
    if (!to) throw invalid("그룹 이름을 입력하세요.");
    await ctx.db.update(agents).set({ groupName: to, updatedAt: new Date() }).where(and(eq(agents.groupName, i.from), isNull(agents.deletedAt)));
    return { ok: true };
  },
});

defineAction({
  name: "agent_duplicate", kind: "write", verb: "agent.write", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await teamAgent(ctx, actor, i.agentId, "agent.write");
    const g = await guardrailRow(ctx, id);
    // 복사: 초안, 한도·속도 제한·문구·글자 수. 자료, 대화, 차단, 사용량, 게시본은 복사하지 않는다
    const { agentId: _a, updatedAt: _b, ...guardrails } = g;
    const agentId = await ctx.db.transaction(async (tx: any) => {
      const next = await insertAgent(tx, { name: [...`${agent.name} 사본`].slice(0, TITLE_MAX).join(""), groupName: agent.groupName, config: readConfig(agent.draftConfig), userId: actor.userId, guardrails });
      await audit(tx, auditActor(actor), "agent.duplicate", { agentId: next, targetId: id });
      return next;
    });
    return { agentId };
  },
});

defineAction({
  name: "agent_delete", kind: "write", verb: "agent.delete", input: S.obj({ agentId: S.int(), confirmName: S.str({ maxLength: 400 }) }, ["agentId", "confirmName"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await teamAgent(ctx, actor, i.agentId, "agent.delete");
    if (cleanName(i.confirmName) !== agent.name) throw new AppError("CONFIRM_MISMATCH");
    // deletedAt을 넣는 즉시 모든 경로가 막힌다. 데이터 정리는 시스템 작업이 묶음으로 한다
    await ctx.db.transaction(async (tx: any) => {
      await tx.update(agents).set({ deletedAt: new Date(), status: "paused", draftConfig: {}, publishedConfig: null, groupName: null, updatedAt: new Date() }).where(eq(agents.id, id));
      await audit(tx, auditActor(actor), "agent.delete", { agentId: id });
    });
    await enqueueJob(ctx.db, ctx.scheduler, { agentId: id, kind: "agent_cleanup", dedupe: `agent_cleanup:${id}` });
    return { ok: true };
  },
});
