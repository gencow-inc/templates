/** gencow/lib/types.ts — 여러 곳이 쓰는 형식 */
import type { MemberStatus, Role } from "./roles";

/** Gencow의 ctx. 시험은 같은 모양의 가짜를 넣는다 */
export type Ctx = any;
/** 요청마다 DB에서 읽은 행위자. 세션의 값은 쓰지 않는다 */
export type Actor = { userId: string; name: string; email: string; role: Role | null; status: MemberStatus | null; requestId: string; origin: string };
export const auditActor = (a: Actor) => ({ type: "member" as const, id: a.userId, label: a.name || a.email });
