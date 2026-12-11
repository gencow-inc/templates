/**
 * gencow/lib/roles.ts — 역할 판정표. 권한은 이 파일 하나로 판정한다.
 *  - 게스트: 로그인하지 않은 사람. 표에 없다. `/api/public/*`만 쓴다(설정의 게스트 검색이 켜져 있을 때)
 *  - member(사용자): 가입한 사람. 관리 화면은 쓰지 못하고 랜딩에서 질문하며 자기 대화를 이어 간다
 *  - admin(관리자): 관리 화면의 모든 일
 * 역할을 더하려면 Role과 아래 표에 열을 더하고, 그 역할이 읽을 표의 정책(lib/rls.ts)을 함께 연다.
 */
import type { ErrorCode } from "./errors";

export type Role = "admin" | "member";
export type MemberStatus = "active" | "removed";

const ADMIN_ONLY: Role[] = ["admin"];
export const VERBS = {
  "agent.read": ADMIN_ONLY, "agent.write": ADMIN_ONLY, "agent.publish": ADMIN_ONLY, "agent.delete": ADMIN_ONLY,
  "source.write": ADMIN_ONLY, "guardrail.write": ADMIN_ONLY,
  "conversation.read": ADMIN_ONLY, "conversation.moderate": ADMIN_ONLY, "conversation.delete_all": ADMIN_ONLY,
  "analytics.read": ADMIN_ONLY, "member.manage": ADMIN_ONLY, "settings.write": ADMIN_ONLY,
} satisfies Record<string, Role[]>;
export type Verb = keyof typeof VERBS;

export type RoleHolder = { role: string | null; status: string | null };
export const isActive = (a: RoleHolder) => a.status === "active" && (a.role === "admin" || a.role === "member");
export const isAdmin = (a: RoleHolder) => isActive(a) && a.role === "admin";
export function check(actor: RoleHolder, verb: Verb): { allow: true } | { allow: false; code: ErrorCode } {
  if (!isActive(actor)) return { allow: false, code: "ACCOUNT_REMOVED" };
  return (VERBS[verb] as string[] | undefined)?.includes(actor.role as string) ? { allow: true } : { allow: false, code: "PERMISSION_DENIED" };
}
export const can = (actor: RoleHolder, verb: Verb) => check(actor, verb).allow;
