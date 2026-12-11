/**
 * gencow/actions/runner.ts — 액션 실행기. 사용자 식별 → DB에서 역할·상태 읽기 → can() → 입력 검증 → 실행.
 * 역할과 상태는 요청마다 DB에서 읽는다(세션에는 옛 값이 남은 기록이 있다). 제거는 다음 요청부터 반영된다.
 */
import { eq } from "drizzle-orm";
import { user } from "../schema-auth";
import { AppError, errorBody, logError } from "../lib/errors";
import { check } from "../lib/roles";
import { appPublicUrl, rand } from "../lib/pure";
import { TEAM_RATE } from "../constants";
import { overLimit } from "../lib/ratelimit";
import { REGISTRY, checkInput, type Actor, type Ctx } from "./lib";

export { errorBody };
export const newRequestId = () => "req_" + rand(9);

export async function loadActor(ctx: Ctx, userId: string, base: { origin?: string; requestId?: string } = {}): Promise<Actor> {
  const [u] = await ctx.db.select({ id: user.id, name: user.name, email: user.email, role: (user as any).role, status: (user as any).status }).from(user).where(eq(user.id, userId)).limit(1);
  if (!u) throw new AppError("AUTH_REQUIRED");
  return { userId: u.id, name: u.name ?? "", email: String(u.email ?? "").toLowerCase(), role: u.role ?? null, status: u.status ?? null, origin: appPublicUrl() || (base.origin ?? ""), requestId: base.requestId ?? newRequestId() };
}

export async function actorFromSession(ctx: Ctx, origin = ""): Promise<Actor> {
  let me: { id: string } | undefined;
  try { me = ctx.auth.requireAuth(); } catch { throw new AppError("AUTH_REQUIRED"); }
  if (!me?.id) throw new AppError("AUTH_REQUIRED");
  return loadActor(ctx, me.id, { origin: /^https?:\/\/[^\s/]+$/.test(origin) ? origin : "" });
}

/** 관리 경로의 속도 제한(사용자당) */
export async function teamRateLimit(ctx: Ctx, actor: Actor) {
  const wait = await overLimit(ctx.db, `team:${actor.userId}`, TEAM_RATE);
  if (wait !== null) throw new AppError("RATE_LIMITED", undefined, { retryAfterSec: wait });
}

/** 역할 판정과 입력 검증. 답변 스트림처럼 액션을 거치지 않는 경로도 같은 문을 지난다 */
export function gateAction(actor: Actor, name: string, rawInput: unknown) {
  const def = REGISTRY[name];
  if (!def) throw new AppError("NOT_FOUND");
  if (def.verb !== "signed_in") {
    const d = check(actor, def.verb);
    if (!d.allow) throw new AppError(d.code);
  }
  return { def, input: checkInput(def.input, rawInput) };
}

export async function runAction(ctx: Ctx, actor: Actor, name: string, rawInput: unknown) {
  const { def, input } = gateAction(actor, name, rawInput);
  try {
    const result = await def.handler(ctx, actor, input);
    if (def.kind === "write") ctx.realtime?.invalidate?.("actions.read");
    return { requestId: actor.requestId, result };
  } catch (e) {
    if (e instanceof AppError) throw e;
    logError(`action:${name}`, e, actor.requestId);
    throw new AppError("INTERNAL");
  }
}
