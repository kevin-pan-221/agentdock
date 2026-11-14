import assert from "node:assert/strict";
import { test } from "node:test";
import { Access, type Member } from "../src/access.js";
import { Store } from "../src/store.js";

const withRoles = (...roles: string[]) => ({ roles }) as unknown as Member;
const cachedRoles = (...roles: string[]) => ({ roles: { cache: new Map(roles.map((id) => [id, {}])) } }) as unknown as Member;

test("the owner always may; others only through the roles and people the owner picked", () => {
  const access = new Access(() => "owner", new Store(":memory:"));
  assert.equal(access.canUse("owner", null), true);
  assert.equal(access.canUse("amy", withRoles("devs")), false, "nobody else at first");

  access.set("allowedRoles", ["devs"]);
  access.set("allowedUsers", ["bob"]);
  access.set("allowedBots", ["amybot"]);
  assert.equal(access.canUse("amy", withRoles("devs")), true);
  assert.equal(access.canUse("amy", cachedRoles("devs")), true);
  assert.equal(access.canUse("cat", withRoles("other")), false);
  assert.equal(access.canUse("bob", null), true);
  assert.equal(access.canUse("amybot", null), true, "a bot allowed to hand work over");

  access.set("allowedRoles", []);
  assert.equal(access.canUse("amy", withRoles("devs")), false, "removing the role removes access");
});

test("before the owner is known, nobody is the owner", () => {
  const access = new Access(() => "", new Store(":memory:"));
  assert.equal(access.isOwner(""), false);
  assert.equal(access.canUse("", null), false);
});
