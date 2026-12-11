/** 모듈 경계: 어느 파일이 어느 DB 평면과 익명 경로를 쓰는가 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { RLS_EXEMPT } from "../gencow/lib/rls.ts";
import { applySchema, newPg } from "./harness.ts";

const root = join(import.meta.dirname, "../gencow");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? (["generated", "migrations"].includes(f) ? [] : files(p)) : p.endsWith(".ts") ? [p] : []; });
const sources = files(root).map((p) => ({ path: relative(root, p), text: readFileSync(p, "utf8") }));
const aiGenerated = /^ai(-errors|-facade|-image|-provider|-speech)?\.ts$/;

test("unsafeDb는 공개 접근 모듈과 시스템 작업 모듈에만 있다", () => {
  const offenders = sources.filter((s) => /unsafeDb/.test(s.text) && !["lib/data/public.ts", "lib/data/system.ts"].includes(s.path) && !aiGenerated.test(s.path)).map((s) => s.path);
  assert.deepEqual(offenders, []);
});

test("확인한 에이전트 번호는 정한 곳에서만 만든다", () => {
  const allowed = ["lib/data/types.ts", "lib/data/public.ts", "lib/data/system.ts", "lib/data/team.ts", "lib/jobs.ts"];
  assert.deepEqual(sources.filter((s) => /\basVerified\(/.test(s.text) && !allowed.includes(s.path)).map((s) => s.path), []);
});

test("모든 표가 행 단위 정책을 갖거나 예외 목록에 이유와 함께 있다", async () => {
  const pg = newPg(); await applySchema(pg);
  const rows = (await pg.query<{ t: string; rls: boolean; n: number }>(`select c.relname t, c.relrowsecurity rls, (select count(*)::int from pg_policies p where p.tablename = c.relname) n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind = 'r'`)).rows;
  for (const r of rows) assert.ok(RLS_EXEMPT[r.t] ? !r.rls : r.rls && r.n > 0, r.t);
});

test("내부 procedure의 이름은 문자열이고, 익명으로 열린 것은 공개 경로뿐이다", () => {
  const index = sources.find((s) => s.path === "index.ts")!.text;
  for (const name of ["jobs.tick", "maintenance.run"]) assert.ok(index.includes(`.name("${name}")`), name);
  assert.deepEqual(sources.filter((s) => /\.allowAnonymous\(\)/.test(s.text)).map((s) => s.path).sort(), ["public.ts"]);
});
