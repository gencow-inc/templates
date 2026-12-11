/** 사용자와 역할: 첫 관리자, 일반 사용자의 범위, 역할 바꾸기, 사용 중지 */
import test from "node:test";
import assert from "node:assert/strict";
import { REGISTRY, SIGNED_IN_ACTIONS } from "../gencow/actions/lib.ts";
import { VERBS } from "../gencow/lib/roles.ts";
import { core, makeEnv } from "./harness.ts";

test("모든 액션에 verb가 있고, 로그인만 확인하는 액션은 정해진 것뿐이다", async () => {
  await makeEnv();
  for (const def of Object.values(REGISTRY)) assert.ok(def.verb === "signed_in" ? SIGNED_IN_ACTIONS.includes(def.name) : def.verb in VERBS, def.name);
});

test("첫 가입자는 관리자, 다음 가입자는 일반 사용자이고 관리 액션을 부르지 못한다", async () => {
  const e = await makeEnv();
  const first = await e.user("첫째"), second = await e.user("둘째");
  assert.equal((await e.run(first, "me")).setupNeeded, true);
  assert.deepEqual(await e.run(first, "session_start"), { status: "active", role: "admin" });
  assert.deepEqual(await e.run(second, "session_start"), { status: "active", role: "member" });
  const me = await e.run(second, "me");
  assert.deepEqual([me.setupNeeded, me.role, me.aiPausedReason], [false, "member", null]);
  await e.run(first, "agent_create", { name: "안내", template: "homepage" });
  // 로그인만 확인하는 액션을 뺀 모든 액션이 거절된다(입력 검증보다 먼저)
  for (const name of Object.keys(REGISTRY).filter((n) => !SIGNED_IN_ACTIONS.includes(n))) assert.equal(await e.fail(second, name), "PERMISSION_DENIED", name);
  // 정책: 일반 사용자의 세션은 DB에서도 0건
  assert.equal(((await e.asUser(second, (c) => c.db.select().from(core.agents))) as unknown[]).length, 0);
});

test("동시에 첫 가입한 둘 가운데 관리자는 하나", async () => {
  const e = await makeEnv();
  const a = await e.user("a"), b = await e.user("b");
  const r: any[] = await Promise.all([e.run(a, "session_start"), e.run(b, "session_start")]);
  assert.equal(r.filter((x) => x.role === "admin").length, 1);
});

test("관리자는 다른 사용자를 관리자로 바꾸고, 사용을 멈추거나 되돌린다. 마지막 관리자는 그대로 둔다", async () => {
  const e = await makeEnv();
  const owner = await e.admin(), mem = await e.member();
  assert.equal(await e.fail(owner, "member_set_role", { userId: owner, role: "member" }), "LAST_ADMIN");
  assert.equal(await e.fail(owner, "member_remove", { userId: owner }), "LAST_ADMIN");
  await e.run(owner, "member_set_role", { userId: mem, role: "admin" });
  await e.run(mem, "agent_list");
  // 둘이 되면 처음 관리자도 내릴 수 있다
  await e.run(mem, "member_set_role", { userId: owner, role: "member" });
  assert.equal(await e.fail(owner, "agent_list"), "PERMISSION_DENIED");
  await e.run(mem, "member_remove", { userId: owner });
  assert.equal((await e.run(owner, "me")).status, "removed");
  assert.equal(await e.fail(owner, "agent_list"), "ACCOUNT_REMOVED");
  assert.deepEqual((await e.run(mem, "member_list")).items.map((x: any) => x.status).sort(), ["active", "removed"]);
  await e.run(mem, "member_restore", { userId: owner });
  assert.deepEqual(await e.run(owner, "session_start"), { status: "active", role: "member" });
});
