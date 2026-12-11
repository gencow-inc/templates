/**
 * jsonb 열(gencow/schema.ts). 플랫폼(Bun SQL)에서 drizzle의 jsonb로 객체를 넘기면 JSON 문자열로 저장되어
 * SQL의 `||`, `->>`가 깨졌다(2026-11-29 dev 앱). 로컬 PGlite로는 그 문제를 다시 만들 수 없어서, 보내는 SQL의 모양과 저장된 값의 종류를 본다.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { unwrapJson } from "../gencow/schema.ts";
import { core, eq } from "./harness.ts";
import { setup } from "./fixtures/sources.ts";

test("jsonb 열은 글자로 보내 SQL에서 `::text::jsonb`로 바꾸고, 객체로 저장된다. SQL의 `->>`와 `||`가 그 값을 읽는다", async () => {
  const s = await setup();
  const config = { mode: "crawl", url: "https://site.example.com/", collecting: true, nested: { a: [1, "가"] } };
  const q = s.e.ctx.system.insert(core.sources).values({ agentId: s.agentId, type: "web", title: "t", config }).toSQL();
  assert.match(q.sql, /::text::jsonb/);
  assert.ok(q.params.includes(JSON.stringify(config)), "객체가 아니라 글자를 보낸다");
  const [row] = await s.e.ctx.system.insert(core.sources).values({ agentId: s.agentId, type: "web", title: "t", config }).returning();
  assert.deepEqual(row.config, config);
  await s.e.ctx.system.update(core.sources).set({ config: sql`${core.sources.config} || ${JSON.stringify({ progress: { read: 1 } })}::text::jsonb` }).where(eq(core.sources.id, row.id));
  const [r] = (await s.e.ctx.system.execute(sql`select jsonb_typeof(config) as kind, config->>'url' as url, config->'progress'->>'read' as read from sources where id = ${row.id}`) as any).rows;
  assert.deepEqual([r.kind, r.url, r.read], ["object", config.url, "1"]);
  const [back] = await s.e.ctx.system.select().from(core.sources).where(eq(core.sources.id, row.id));
  assert.deepEqual([back.config.collecting, back.config.progress], [true, { read: 1 }]);
});

test("예전에 JSON 문자열로 저장된 값도 객체로 읽는다", () => {
  const obj = { a: 1, b: ["x"] };
  assert.deepEqual(unwrapJson(JSON.stringify(obj)), obj);
  assert.deepEqual(unwrapJson(JSON.stringify(JSON.stringify(obj))), obj);
  assert.deepEqual(unwrapJson(obj), obj);
  assert.equal(unwrapJson(null), null);
  assert.equal(unwrapJson("그냥 글"), "그냥 글");
});
