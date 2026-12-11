/**
 * gencow/lib/audit.ts — 감사 기록. 정해 둔 사건 종류만 받는다. 질문·답·연락처 본문과 비밀값을 넣지 않는다.
 */
import { auditEvents } from "../schema";

export const AUDIT_TYPES = [
  "member.first_admin", "member.role", "member.remove", "member.restore",
  "agent.create", "agent.duplicate", "agent.delete", "agent.publish", "agent.discard", "agent.pause", "agent.resume",
  "guardrail.update", "block.add", "block.remove",
  "source.delete", "source.export", "conversation.delete", "conversation.delete_all", "settings.update",
] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];

export type AuditActor = { type: "member" | "system"; id: string | null; label: string };
export async function audit(db: any, actor: AuditActor, type: AuditType, o: { agentId?: number | null; targetId?: string | number | null; detail?: Record<string, string | number | boolean | null | string[]> } = {}) {
  if (!AUDIT_TYPES.includes(type)) throw new Error(`정하지 않은 감사 사건: ${type}`);
  await db.insert(auditEvents).values({
    actorType: actor.type, actorId: actor.id, actorLabel: actor.label, type, agentId: o.agentId ?? null,
    targetId: o.targetId === undefined || o.targetId === null ? null : String(o.targetId), detail: o.detail ?? {},
  });
}
