/** 에이전트: 만들기, 설정 저장, 복제, 삭제, 그룹, 학습 상태 */
import test from "node:test";
import assert from "node:assert/strict";
import { agentSourceStatus } from "../gencow/lib/agent-status.ts";
import { defaultConfig, validateConfig } from "../gencow/lib/config.ts";
import { core, eq, makeEnv } from "./harness.ts";

test("기본 설정은 검증을 지나고, 틀마다 지시문이 있다. 하는 일은 앞에 붙는다", () => {
  for (const template of ["homepage", "support", "sales", "blank"] as const) assert.deepEqual(validateConfig(defaultConfig({ template })), []);
  assert.match(defaultConfig({ template: "support", job: "주문 안내" }).instructions.general, /^이 에이전트가 하는 일: 주문 안내/);
});

test("두 에이전트의 설정이 섞이지 않고, 옛 baseRev 저장은 STALE_DRAFT, 긴 지시문은 저장되지 않는다", async () => {
  const e = await makeEnv();
  const owner = await e.admin();
  const a = (await e.run(owner, "agent_create", { name: "A", template: "homepage" })).agentId;
  const b = (await e.run(owner, "agent_create", { name: "B", template: "blank" })).agentId;
  await e.run(owner, "agent_update_draft", { agentId: a, baseRev: 1, patch: { instructions: { general: "A만의 지시" }, extraFromLater: { keep: true } } });
  const ga = await e.run(owner, "agent_get", { agentId: a }), gb = await e.run(owner, "agent_get", { agentId: b });
  assert.equal(ga.draftConfig.instructions.general, "A만의 지시");
  assert.equal(gb.draftConfig.instructions.general, "");
  assert.deepEqual(ga.draftConfig.extraFromLater, { keep: true }, "모르는 필드를 보존한다");
  assert.equal(ga.draftRev, 2);
  assert.equal(await e.fail(owner, "agent_update_draft", { agentId: a, baseRev: 1, patch: { model: "balanced" } }), "STALE_DRAFT");
  assert.equal(await e.fail(owner, "agent_update_draft", { agentId: a, baseRev: 2, patch: { instructions: { general: "가".repeat(30_001), guardrails: "" } } }), "VALIDATION_FAILED");
  assert.equal(await e.fail(owner, "agent_update_draft", { agentId: a, baseRev: 2, patch: { model: "없는 등급" } }), "VALIDATION_FAILED");
});

test("복제는 설정과 가드레일만 복사하고 새 공개 ID를 준다", async () => {
  const e = await makeEnv();
  const owner = await e.admin();
  const a = (await e.run(owner, "agent_create", { name: "원본", template: "sales" })).agentId;
  await e.ctx.system.update(core.agentGuardrails).set({ dailyAnswerLimit: 50, limitMessage: "오늘은 끝" }).where(eq(core.agentGuardrails.agentId, a));
  await e.ctx.system.insert(core.blocks).values({ agentId: a, kind: "ip", value: "h" });
  await e.ctx.system.insert(core.sources).values({ agentId: a, type: "text", title: "글" });
  await e.ctx.system.update(core.agents).set({ publishedConfig: { v: 1 }, status: "live" }).where(eq(core.agents.id, a));
  const copy = (await e.run(owner, "agent_duplicate", { agentId: a })).agentId;
  const [x, y] = [await e.run(owner, "agent_get", { agentId: a }), await e.run(owner, "agent_get", { agentId: copy })];
  assert.equal(y.name, "원본 사본");
  assert.notEqual(y.publicId, x.publicId);
  assert.equal(y.status, "draft"); assert.equal(y.publishedConfig, null); assert.equal(y.stats.sources, 0);
  const [g] = await e.ctx.system.select().from(core.agentGuardrails).where(eq(core.agentGuardrails.agentId, copy));
  assert.deepEqual([g.dailyAnswerLimit, g.limitMessage], [50, "오늘은 끝"]);
  assert.equal((await e.ctx.system.select().from(core.blocks).where(eq(core.blocks.agentId, copy))).length, 0);
});

test("일반 사용자는 에이전트를 만들거나 지우지 못한다. 삭제는 이름을 확인하고, 지운 에이전트의 액션은 NOT_FOUND", async () => {
  const e = await makeEnv();
  const owner = await e.admin(), mem = await e.member();
  const a = (await e.run(owner, "agent_create", { name: "지울 것", template: "blank" })).agentId;
  assert.equal(await e.fail(mem, "agent_create", { name: "x", template: "blank" }), "PERMISSION_DENIED");
  assert.equal(await e.fail(mem, "agent_delete", { agentId: a, confirmName: "지울 것" }), "PERMISSION_DENIED");
  assert.equal(await e.fail(owner, "agent_delete", { agentId: a, confirmName: "다른 이름" }), "CONFIRM_MISMATCH");
  await e.run(owner, "agent_delete", { agentId: a, confirmName: "지울 것" });
  assert.equal(await e.fail(owner, "agent_get", { agentId: a }), "NOT_FOUND");
  assert.equal(await e.fail(owner, "agent_rename", { agentId: a, name: "x" }), "NOT_FOUND");
  assert.equal((await e.run(owner, "agent_list")).items.length, 0);
});

test("그룹은 관리자가 함께 보고, 이름 바꾸기는 그 그룹 전부를 바꾼다", async () => {
  const e = await makeEnv();
  const owner = await e.admin(), mem = await e.user("둘째 관리자", { role: "admin" });
  const ids = [];
  for (const name of ["x", "y"]) ids.push((await e.run(owner, "agent_create", { name, template: "blank" })).agentId);
  for (const id of ids) await e.run(owner, "agent_set_group", { agentId: id, group: "고객" });
  await e.run(mem, "agent_group_rename", { from: "고객", to: "고객 지원" });
  assert.deepEqual((await e.run(owner, "agent_list")).items.map((a: any) => a.groupName), ["고객 지원", "고객 지원"]);
  await e.run(owner, "agent_set_group", { agentId: ids[0], group: null });
  assert.equal((await e.run(mem, "agent_list")).items[0].groupName, null);
});

test("학습 상태는 켜진 자료로 위에서부터 처음 맞는 값", () => {
  const s = (status: string, enabled = true) => ({ status, enabled });
  assert.equal(agentSourceStatus([s("ready"), s("processing")]), "training");
  assert.equal(agentSourceStatus([]), "untrained");
  assert.equal(agentSourceStatus([s("ready", false)]), "untrained");
  assert.equal(agentSourceStatus([s("review")]), "untrained");
  assert.equal(agentSourceStatus([s("review"), s("ready")]), "trained");
  assert.equal(agentSourceStatus([s("ready"), s("partial")]), "failed");
  assert.equal(agentSourceStatus([s("failed")]), "failed");
});
