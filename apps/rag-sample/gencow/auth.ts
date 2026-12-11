/**
 * gencow/auth.ts — 인증 설정. 이메일·비밀번호로 누구나 가입한다. 사용자에 역할(role)과 상태(status)를 더한다.
 * 가입하면 바로 일반 사용자(member, active)다. 첫 관리자는 session_start, 그 뒤의 역할과 제거는 member_* 액션이 정한다(actions/team.ts).
 * 권한 검사는 세션의 값이 아니라 DB의 값으로 한다(actions/runner.ts).
 */
import { defineAuth } from "@gencow/core";

export default defineAuth({
  user: {
    additionalFields: {
      role: { type: "text", default: "member" },
      status: { type: "text", default: "active" },
    },
  },
  betterAuth: (defaults: any) => ({
    ...defaults,
    emailAndPassword: { ...((defaults.emailAndPassword as Record<string, unknown>) ?? {}), minPasswordLength: 8 },
  }),
} as any);
