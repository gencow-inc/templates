/**
 * gencow/lib/rls.ts — 행 단위 정책. 로그인 세션 경로의 두 번째 겹이다. 첫 겹은 `can()`이다.
 *  - 앱의 표는 관리자 세션만 읽고 쓴다. `audit_events`는 추가만 로그인한 사람에게, 읽기는 관리자만.
 *  - 게스트와 일반 사용자의 질문, 예약 실행, cron, 워크플로의 `ctx.db`는 0건이다. 그 경로는 lib/data/public.ts와 system.ts만 쓴다.
 *  - 로컬 런타임은 정책을 강제하지 않는다.
 * 정책이 참조하는 함수는 생성된 마이그레이션에 들어가지 않는다. `migrations/*_rag_fn`이 따로 만든다(test/migration.test.ts).
 */
import { sql, type SQL } from "drizzle-orm";
import { tableRls } from "@gencow/core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export const RAG_FN_SQL = `CREATE OR REPLACE FUNCTION rag_is_admin() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM "user" u WHERE u.id = nullif(current_setting('app.user_id', true), '') AND u.status = 'active' AND u.role = 'admin');
END
$$;`;
export const RAG_FN_NAMES = ["rag_is_admin"];

export const ADMIN = sql`(select rag_is_admin())`;
/** 로그인한 사용자(관리자가 아니어도) */
export const SIGNED_IN = sql`nullif(current_setting('app.user_id', true), '') is not null`;

type Cols = Record<string, AnyPgColumn>;
type Cmd = "select" | "insert" | "update" | "delete";
export const policy = <T extends Cols>(t: T, read: SQL, write: SQL) =>
  tableRls(t).where(read, { commands: ["select"] as Cmd[] as ["select"] }).where(write, { commands: ["insert", "update", "delete"] as Cmd[] as ["insert", "update", "delete"] }).build();
/** 읽기 조건과 추가 조건만 연다. 고치기와 지우기 정책이 없어 세션에서는 할 수 없다 */
export const appendOnly = <T extends Cols>(t: T, read: SQL, insert: SQL) =>
  tableRls(t).where(read, { commands: ["select"] as Cmd[] as ["select"] }).where(insert, { commands: ["insert"] as Cmd[] as ["insert"] }).build();
/** 관리자만 읽고 쓴다 */
export const adminTable = <T extends Cols>(t: T) => policy(t, ADMIN, ADMIN);

/** 정책을 걸지 않는 표와 이유. test/rls.test.ts가 "모든 표가 정책을 갖거나 여기에 있다"를 지킨다 */
export const RLS_EXEMPT: Record<string, string> = {
  rate_counters: "속도 제한 카운터. 키는 해시이고 내용이 없다. 로그인 전 경로도 쓴다",
  user: "인증 표(Gencow 관리)", session: "인증 표(Gencow 관리)", account: "인증 표(Gencow 관리)",
  verification: "인증 표(Gencow 관리)", rate_limit: "인증 표(Gencow 관리)", jwks: "인증 표(Gencow 관리)",
};
