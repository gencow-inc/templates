/**
 * gencow/actions/guardrails.ts — 가드레일과 차단. 게시를 기다리지 않고 바로 적용한다.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { agentGuardrails, blocks, conversations, usageDaily } from "../schema";
import { user } from "../schema-auth";
import { GUARD_MESSAGE_MAX, IP_RATE_LIMIT_RANGE, IP_RATE_WINDOW_RANGE, MAX_MESSAGE_CHARS_MAX } from "../constants";
import { AppError, notFound } from "../lib/errors";
import { audit } from "../lib/audit";
import { DEFAULT_LIMIT_MESSAGE, DEFAULT_RATE_MESSAGE } from "../lib/config";
import { today } from "../lib/quota";
import { guardrailRow, teamAgent } from "../lib/data/team";
import { auditActor, type Ctx } from "../lib/types";
import type { VerifiedAgentId } from "../lib/data/types";
import { S, defineAction } from "./lib";

/** 차단 대상: 게스트(방문자 번호), 로그인한 사용자(user.id), IP(해시) */
export const BLOCK_KINDS = ["visitor", "user", "ip"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

async function guardrailView(ctx: Ctx, id: VerifiedAgentId) {
  const g = await guardrailRow(ctx, id);
  const list = await ctx.db.select().from(blocks).where(eq(blocks.agentId, id)).orderBy(desc(blocks.id)).limit(500);
  const [use] = await ctx.db.select().from(usageDaily).where(and(eq(usageDaily.agentId, id), eq(usageDaily.date, today()))).limit(1);
  const userIds = list.filter((b: any) => b.kind === "user").map((b: any) => b.value as string);
  const names = new Map<string, string>((userIds.length ? await ctx.db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, userIds)) : []).map((u: any) => [u.id, u.email || u.name]));
  const label = (b: any) => (b.kind === "ip" ? "IP 차단" : b.kind === "user" ? `사용자 ${names.get(b.value) ?? "(없음)"}` : `게스트 ${b.value}`);
  return {
    ipLimit: g.ipLimit, ipWindowSec: g.ipWindowSec, dailyAnswerLimit: g.dailyAnswerLimit, maxMessageChars: g.maxMessageChars,
    limitMessage: g.limitMessage, rateMessage: g.rateMessage, defaults: { limitMessage: DEFAULT_LIMIT_MESSAGE, rateMessage: DEFAULT_RATE_MESSAGE, maxMessageCharsMax: MAX_MESSAGE_CHARS_MAX },
    todayAnswers: use?.answers ?? 0,
    // IP 해시는 화면에 보내지 않는다
    blocks: list.map((b: any) => ({ id: b.id, kind: b.kind, label: label(b), createdAt: b.createdAt.toISOString() })),
  };
}

defineAction({
  name: "guardrail_get", kind: "read", verb: "agent.read", input: S.obj({ agentId: S.int() }, ["agentId"]),
  async handler(ctx, actor, i) { const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read"); return guardrailView(ctx, id); },
});

defineAction({
  name: "guardrail_update", kind: "write", verb: "guardrail.write",
  input: S.obj({
    agentId: S.int(),
    ipLimit: S.int({ minimum: IP_RATE_LIMIT_RANGE.min, maximum: IP_RATE_LIMIT_RANGE.max }), ipWindowSec: S.int({ minimum: IP_RATE_WINDOW_RANGE.min, maximum: IP_RATE_WINDOW_RANGE.max }),
    dailyAnswerLimit: S.nul(S.int({ maximum: 1_000_000 })), maxMessageChars: S.int({ minimum: 1, maximum: MAX_MESSAGE_CHARS_MAX }),
    limitMessage: S.str({ maxLength: GUARD_MESSAGE_MAX }), rateMessage: S.str({ maxLength: GUARD_MESSAGE_MAX }),
  }, ["agentId"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "guardrail.write");
    const { agentId: _, ...patch } = i;
    const set: Record<string, unknown> = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length) {
      await ctx.db.update(agentGuardrails).set({ ...set, updatedAt: new Date() }).where(eq(agentGuardrails.agentId, id));
      await audit(ctx.db, auditActor(actor), "guardrail.update", { agentId: id, detail: { fields: Object.keys(set) } });
    }
    return guardrailView(ctx, id);
  },
});

defineAction({
  name: "block_add", kind: "write", verb: "guardrail.write", input: S.obj({ agentId: S.int(), conversationId: S.int(), kind: S.enm(BLOCK_KINDS) }, ["agentId", "conversationId", "kind"]),
  async handler(ctx, actor, i: { agentId: number; conversationId: number; kind: BlockKind }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "guardrail.write");
    const [c] = await ctx.db.select().from(conversations).where(and(eq(conversations.id, i.conversationId), eq(conversations.agentId, id))).limit(1);
    if (!c) throw notFound();
    const value = i.kind === "visitor" ? (c.visitorId ? String(c.visitorId) : null) : i.kind === "user" ? c.userId : c.ipHash;
    if (!value) throw new AppError("CONFLICT", i.kind === "ip" ? "이 대화에는 IP 기록이 없습니다." : "이 대화에서 차단할 사람을 찾지 못했습니다.");
    if (value === actor.userId) throw new AppError("CONFLICT", "자기 자신은 차단할 수 없습니다.");
    await ctx.db.insert(blocks).values({ agentId: id, kind: i.kind, value, createdBy: actor.userId }).onConflictDoNothing();
    await audit(ctx.db, auditActor(actor), "block.add", { agentId: id, targetId: i.conversationId, detail: { kind: i.kind } });
    return { ok: true };
  },
});
defineAction({
  name: "block_remove", kind: "write", verb: "guardrail.write", input: S.obj({ agentId: S.int(), blockId: S.int() }, ["agentId", "blockId"]),
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "guardrail.write");
    const r = await ctx.db.delete(blocks).where(and(eq(blocks.id, i.blockId), eq(blocks.agentId, id))).returning({ id: blocks.id });
    if (!r.length) throw notFound();
    await audit(ctx.db, auditActor(actor), "block.remove", { agentId: id, targetId: i.blockId });
    return { ok: true };
  },
});
