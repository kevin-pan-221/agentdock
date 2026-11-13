import assert from "node:assert/strict";
import { test } from "node:test";
import { Access, type Member } from "../src/access.js";

const withRoles = (...roles: string[]) => ({ roles }) as unknown as Member;
const cachedRoles = (...roles: string[]) => ({ roles: { cache: new Map(roles.map((id) => [id, {}])) } }) as unknown as Member;

test("the AgentDock User role grants use; approvals stay with the task's starter and the owner", () => {
  const access = new Access(() => "owner", () => "role");
  assert.equal(access.canUse("owner", null), true);
  assert.equal(access.canUse("amy", withRoles("role")), true);
  assert.equal(access.canUse("amy", cachedRoles("role")), true);
  assert.equal(access.canUse("bob", withRoles("other")), false);
  assert.equal(access.canUse("bob", null), false);

  assert.equal(access.canApprove("amy", withRoles("role"), "amy"), true);
  assert.equal(access.canApprove("amy", withRoles("role"), "bob"), false);
  assert.equal(access.canApprove("amy", withRoles(), "amy"), false, "losing the role ends approvals too");
  assert.equal(access.canApprove("owner", null, "amy"), true);
});

test("nobody but the owner gets in before setup has made the role", () => {
  const access = new Access(() => "owner", () => undefined);
  assert.equal(access.canUse("amy", withRoles("role")), false);
  assert.equal(new Access(() => "", () => "role").isOwner(""), false);
});
