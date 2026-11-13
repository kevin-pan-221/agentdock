import assert from "node:assert/strict";
import { test } from "node:test";
import { Access, type Member } from "../src/access.js";

const withRoles = (...roles: string[]) => ({ roles }) as unknown as Member;
const cachedRoles = (...roles: string[]) => ({ roles: { cache: new Map(roles.map((id) => [id, {}])) } }) as unknown as Member;

test("the AgentDock User role grants use; an agent answers to its owner until shared", () => {
  const access = new Access(() => "owner", () => "role");
  assert.equal(access.canUse("owner", null), true);
  assert.equal(access.canUse("amy", withRoles("role")), true);
  assert.equal(access.canUse("amy", cachedRoles("role")), true);
  assert.equal(access.canUse("bob", withRoles("other")), false);
  assert.equal(access.canUse("bob", null), false);

  const amysAgent = { ownerId: "amy", shared: false, usersRoleId: "amys-users" };
  assert.equal(access.canPing("amy", withRoles("role"), amysAgent), true);
  assert.equal(access.canPing("bob", withRoles("role"), amysAgent), false, "not shared yet");
  assert.equal(access.canPing("bob", withRoles("role"), { ...amysAgent, shared: true }), true);
  assert.equal(access.canPing("cat", withRoles("role", "amys-users"), amysAgent), true, "shared with Cat through the agent's users role");
  assert.equal(access.canPing("cat", withRoles("amys-users"), amysAgent), false, "still needs the AgentDock User role");
  assert.equal(access.canPing("amy", withRoles(), amysAgent), false, "losing the role stops even your own agents");
  assert.equal(access.canPing("owner", null, amysAgent), false, "the bot's owner doesn't get into Amy's machine");
});

test("nobody but the owner gets in before setup has made the role", () => {
  const access = new Access(() => "owner", () => undefined);
  assert.equal(access.canUse("amy", withRoles("role")), false);
  assert.equal(new Access(() => "", () => "role").isOwner(""), false);
});
