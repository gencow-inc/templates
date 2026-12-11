/** gencow/actions/publish.ts — 초안과 게시본. 랜딩에는 게시본만 적용한다 */
import { and, eq } from "drizzle-orm";
import { agents } from "../schema";
import { AppError } from "../lib/errors";
import { audit } from "../lib/audit";
import { configChanges, readConfig } from "../lib/config";
import { publishBlockers, publishWarnings } from "../lib/publish-check";
import { appSettings, guardrailRow, teamAgent } from "../lib/data/team";
import { auditActor, type Actor, type Ctx } from "../lib/types";
import { S, defineAction } from "./lib";

async function load(ctx: Ctx, actor: Actor, agentId: number) {
  const { id, agent } = await teamAgent(ctx, actor, agentId, "agent.publish");
  return { id, agent };
}
const stale = (rev: number) => new AppError("STALE_DRAFT", undefined, { draftRev: rev });

defineAction({
  name: "publish_preview", kind: "read", verb: "agent.publish", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await load(ctx, actor, i.agentId);
    return {
      draftRev: agent.draftRev, published: !!agent.publishedConfig, publishedAt: agent.publishedAt?.toISOString() ?? null,
      changes: configChanges(agent.publishedConfig, agent.draftConfig),
      blockers: await publishBlockers(ctx.db, agent, await guardrailRow(ctx, id), await appSettings(ctx)),
      warnings: publishWarnings(agent),
    };
  },
});

defineAction({
  name: "publish", kind: "write", verb: "agent.publish", input: S.obj({ agentId: S.int(), draftRev: S.int() }, ["agentId", "draftRev"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await load(ctx, actor, i.agentId);
    if (agent.draftRev !== i.draftRev) throw stale(agent.draftRev);
    const blockers = await publishBlockers(ctx.db, agent, await guardrailRow(ctx, id), await appSettings(ctx));
    if (blockers.length) throw new AppError("PUBLISH_BLOCKED", undefined, { blockers });
    const publishedAt = new Date();
    await ctx.db.transaction(async (tx: any) => {
      // 멈춘 에이전트를 게시해도 멈춤은 풀지 않는다
      const r = await tx.update(agents).set({ publishedConfig: readConfig(agent.draftConfig), publishedAt, publishedBy: actor.userId, status: agent.status === "paused" ? "paused" : "live", updatedAt: publishedAt })
        .where(and(eq(agents.id, id), eq(agents.draftRev, i.draftRev))).returning({ id: agents.id });
      if (!r.length) throw stale(i.draftRev + 1);
      await audit(tx, auditActor(actor), "agent.publish", { agentId: id });
    });
    return { publishedAt: publishedAt.toISOString() };
  },
});

defineAction({
  name: "draft_discard", kind: "write", verb: "agent.publish", input: S.obj({ agentId: S.int(), draftRev: S.int() }, ["agentId", "draftRev"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await load(ctx, actor, i.agentId);
    if (!agent.publishedConfig) throw new AppError("CONFLICT", "게시한 적이 없어 되돌릴 게시본이 없습니다.");
    if (agent.draftRev !== i.draftRev) throw stale(agent.draftRev);
    const r = await ctx.db.update(agents).set({ draftConfig: readConfig(agent.publishedConfig), draftRev: i.draftRev + 1, updatedAt: new Date() }).where(and(eq(agents.id, id), eq(agents.draftRev, i.draftRev))).returning({ draftRev: agents.draftRev });
    if (!r.length) throw stale(i.draftRev + 1);
    await audit(ctx.db, auditActor(actor), "agent.discard", { agentId: id });
    return { draftRev: r[0].draftRev };
  },
});

defineAction({
  name: "agent_set_paused", kind: "write", verb: "agent.publish", input: S.obj({ agentId: S.int(), paused: S.bool() }, ["agentId", "paused"]),
  async handler(ctx, actor, i) {
    const { id, agent } = await load(ctx, actor, i.agentId);
    if (!agent.publishedConfig) throw new AppError("CONFLICT", "게시한 적이 없는 에이전트입니다.");
    const status = i.paused ? "paused" : "live";
    await ctx.db.update(agents).set({ status, updatedAt: new Date() }).where(eq(agents.id, id));
    await audit(ctx.db, auditActor(actor), i.paused ? "agent.pause" : "agent.resume", { agentId: id });
    return { status };
  },
});
