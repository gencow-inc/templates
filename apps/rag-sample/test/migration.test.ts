/** 마이그레이션 파일이 현재 스키마(코드)와 같은 표·열·색인·정책을 만드는지 지킨다. 함수 마이그레이션이 먼저이고 lib/rls.ts와 같다 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { RAG_FN_NAMES, RAG_FN_SQL } from "../gencow/lib/rls.ts";
import { applyMigrations, applySchema, newPg } from "./harness.ts";

const q = async (pg: PGlite, s: string) => (await pg.query<{ s: string }>(s)).rows.map((r) => r.s);
const columns = (pg: PGlite) => q(pg, `select table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(udt_name,'') s from information_schema.columns where table_schema='public' order by 1`);
const policies = (pg: PGlite) => q(pg, `select tablename||'|'||policyname||'|'||cmd||'|'||coalesce(qual,'')||'|'||coalesce(with_check,'') s from pg_policies where schemaname='public' order by 1`);
const indexes = (pg: PGlite) => q(pg, `select indexdef s from pg_indexes where schemaname='public' order by 1`);
const rlsFlags = (pg: PGlite) => q(pg, `select c.relname||':'||c.relrowsecurity s from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1`);

test("마이그레이션 파일이 현재 스키마와 같은 표, 열, 색인, 정책, 함수를 만든다", async () => {
  const a = newPg(), b = newPg();
  await applySchema(a); await applyMigrations(b);
  assert.deepEqual(await columns(b), await columns(a), "열(스키마를 고쳤다면 `pnpm db:generate`로 새 마이그레이션을 더하세요)");
  assert.deepEqual(await indexes(b), await indexes(a), "색인");
  assert.ok((await policies(a)).length >= 14 * 2);
  assert.deepEqual(await policies(b), await policies(a), "정책");
  assert.deepEqual(await rlsFlags(b), await rlsFlags(a));
  assert.deepEqual(await q(b, `select proname s from pg_proc where prosecdef and proname like 'rag\\_%' order by 1`), [...RAG_FN_NAMES].sort());
  const idx = (await indexes(b)).join("\n");
  assert.match(idx, /USING gin \(tsv\)/); assert.match(idx, /USING hnsw \(embedding vector_cosine_ops\)/);
});

test("함수 마이그레이션은 첫 번째이고 lib/rls.ts의 SQL과 같다", () => {
  const root = join(import.meta.dirname, "../gencow/migrations"), dirs = readdirSync(root).sort();
  assert.match(dirs[0], /_rag_fn$/);
  assert.equal(readFileSync(join(root, dirs[0], "migration.sql"), "utf8").trim(), RAG_FN_SQL.trim());
});
