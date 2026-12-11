/**
 * gencow/actions/team.ts — 내 정보, 첫 관리자, 사용자 목록, 역할, 제거. 가입하면 바로 일반 사용자다(auth.ts의 기본값).
 */
import { and, eq, sql } from "drizzle-orm";
import { user } from "../schema-auth";
import { settings } from "../schema";
import { AppError, notFound } from "../lib/errors";
import { audit } from "../lib/audit";
import { isAdmin } from "../lib/roles";
import { features } from "../lib/features";
import { auditActor, type Actor, type Ctx } from "../lib/types";
import { S, defineAction } from "./lib";

const U = user as any;
/** 첫 관리자와 마지막 관리자 판정을 줄 세운다 */
const lockMembers = (tx: any) => tx.execute(sql`select pg_advisory_xact_lock(7401)`);
const activeAdmins = async (tx: any): Promise<string[]> => (await tx.select({ id: user.id }).from(user).where(and(eq(U.role, "admin"), eq(U.status, "active")))).map((r: any) => r.id);

defineAction({
  name: "me", kind: "read", verb: "signed_in", input: S.obj(),
  async handler(ctx, actor) {
    const setupNeeded = !(await activeAdmins(ctx.db)).length;
    const [s] = isAdmin(actor) ? await ctx.db.select().from(settings).where(eq(settings.id, 1)).limit(1) : [];
    return {
      user: { id: actor.userId, name: actor.name, email: actor.email }, role: actor.role, status: actor.status, setupNeeded,
      orgName: s?.orgName ?? "", appLimitSet: s?.dailyAnswerLimit != null, aiPausedReason: s?.aiPausedReason ?? null, features: features(),
    };
  },
});

/** 로그인한 뒤 화면이 한 번 부른다. 관리자가 아직 없으면 이 사람이 첫 관리자가 된다 */
defineAction({
  name: "session_start", kind: "write", verb: "signed_in", input: S.obj(),
  async handler(ctx, actor) {
    return ctx.db.transaction(async (tx: any) => {
      await lockMembers(tx);
      const [me] = await tx.select({ role: U.role, status: U.status }).from(user).where(eq(user.id, actor.userId)).limit(1);
      if (!me) throw new AppError("AUTH_REQUIRED");
      if (me.status !== "active" || (await activeAdmins(tx)).length) return { status: me.status, role: me.role };
      await tx.update(user).set({ role: "admin" } as any).where(eq(user.id, actor.userId));
      await audit(tx, auditActor(actor), "member.first_admin", { targetId: actor.userId });
      return { status: "active", role: "admin" };
    });
  },
});

defineAction({
  name: "member_list", kind: "read", verb: "member.manage", input: S.obj(),
  async handler(ctx) {
    return { items: await ctx.db.select({ id: user.id, name: user.name, email: user.email, role: U.role, status: U.status, createdAt: user.createdAt }).from(user).orderBy(user.createdAt) };
  },
});

/** 대상을 바꾸기 전에 마지막 관리자를 확인한다. 제거하면 일반 사용자로 내린다(되돌려도 관리자가 되지 않는다) */
async function changeMember(ctx: Ctx, actor: Actor, userId: string, set: { role: "admin" | "member" } | { status: "removed" | "active" }) {
  await ctx.db.transaction(async (tx: any) => {
    await lockMembers(tx);
    const [target] = await tx.select({ id: user.id, role: U.role, status: U.status }).from(user).where(eq(user.id, userId)).limit(1);
    const restoring = "status" in set && set.status === "active";
    if (!target || target.status !== (restoring ? "removed" : "active")) throw notFound();
    const losesAdmin = target.role === "admin" && ("status" in set ? set.status === "removed" : set.role === "member");
    if (losesAdmin && (await activeAdmins(tx)).length <= 1) throw new AppError("LAST_ADMIN");
    await tx.update(user).set(("status" in set ? { status: set.status, role: "member" } : set) as any).where(eq(user.id, userId));
    const type = "role" in set ? "member.role" : restoring ? "member.restore" : "member.remove";
    await audit(tx, auditActor(actor), type, { targetId: userId, detail: "role" in set ? { role: set.role } : {} });
  });
  return { ok: true };
}
const USER_ID = S.str({ maxLength: 100 });
defineAction({
  name: "member_set_role", kind: "write", verb: "member.manage", input: S.obj({ userId: USER_ID, role: S.enm(["admin", "member"]) }, ["userId", "role"]),
  handler: (ctx, actor, i) => changeMember(ctx, actor, i.userId, { role: i.role }),
});
defineAction({
  name: "member_remove", kind: "write", verb: "member.manage", input: S.obj({ userId: USER_ID }, ["userId"]),
  handler: (ctx, actor, i) => changeMember(ctx, actor, i.userId, { status: "removed" }),
});
defineAction({
  name: "member_restore", kind: "write", verb: "member.manage", input: S.obj({ userId: USER_ID }, ["userId"]),
  handler: (ctx, actor, i) => changeMember(ctx, actor, i.userId, { status: "active" }),
});
