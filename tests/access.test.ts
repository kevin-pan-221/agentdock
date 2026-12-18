import assert from "node:assert/strict";
import { test } from "node:test";
import { Access, type Member } from "../src/access.js";
import { capLevel } from "../src/agents/types.js";
import { Store } from "../src/store.js";

const withRoles = (...roles: string[]) => ({ roles }) as unknown as Member;
const cachedRoles = (...roles: string[]) => ({ roles: { cache: new Map(roles.map((id) => [id, {}])) } }) as unknown as Member;

test("who can use the bot: just the owner, everyone in the server, or picked roles and people", () => {
  const access = new Access(() => "owner", new Store(":memory:"));
  assert.equal(access.audience, "me");
  assert.equal(access.canUse("owner", null), true);
  assert.equal(access.canUse("amy", withRoles("devs")), false, "nobody else at first");

  access.audience = "everyone";
  assert.equal(access.canUse("amy", withRoles()), true);
  assert.equal(access.canUse("stranger", null), false, "everyone means members of the server");

  access.audience = "picked";
  access.set("allowedRoles", ["devs"]);
  access.set("allowedUsers", ["bob"]);
  assert.equal(access.canUse("amy", withRoles("devs")), true);
  assert.equal(access.canUse("amy", cachedRoles("devs")), true);
  assert.equal(access.canUse("amy", withRoles("gamers", "devs")), true, "one picked role is enough");
  assert.equal(access.canUse("cat", withRoles("other")), false);
  assert.equal(access.canUse("cat", withRoles()), false, "no roles at all isn't a picked role");
  assert.equal(access.canUse("bob", null), true);
  assert.equal(access.canUse("stranger", null), false, "nor anyone who isn't in the server");

  access.audience = "me";
  assert.equal(access.canUse("bob", null), false, "the picked list only counts when it's chosen");
});

test("an agent's own 'who' replaces the bot's for that agent only, and clearing it goes back", () => {
  const access = new Access(() => "owner", new Store(":memory:"));
  access.setOverride("antigravity", "everyone");
  assert.equal(access.canUse("amy", withRoles(), "antigravity"), true);
  assert.equal(access.canUse("amy", withRoles(), "codex"), false, "the others follow the bot: just the owner");
  assert.deepEqual(access.usable("amy", withRoles(), ["claude", "codex", "antigravity"]), ["antigravity"]);
  assert.equal(access.canUseAny("amy", withRoles(), ["codex", "antigravity"]), true);

  access.audience = "everyone";
  access.setOverride("codex", "picked");
  access.set("allowedUsers", ["bob"], "codex");
  assert.equal(access.canUse("amy", withRoles(), "codex"), false, "codex's own list, not the bot's everyone");
  assert.equal(access.canUse("bob", null, "codex"), true);
  assert.equal(access.canUse("owner", null, "codex"), true, "the owner always can");

  access.setOverride("codex", undefined);
  assert.equal(access.override("codex"), undefined);
  assert.equal(access.canUse("amy", withRoles(), "codex"), true, "back to the bot's everyone");
  assert.equal(access.canUseAny("owner", null, []), true, "the owner passes even with no agents set up");
  assert.equal(access.canUseAny("amy", withRoles(), []), false);
});

test("bots set up before the audience choice keep their picked roles and people", () => {
  const store = new Store(":memory:");
  store.setSetting("allowedUsers", JSON.stringify(["bob"]));
  assert.equal(new Access(() => "owner", store).audience, "picked");
});

test("one level for the whole bot, held to the cap set on the machine", () => {
  const store = new Store(":memory:");
  assert.equal(new Access(() => "owner", store).level, "ask", "ask first until the owner says otherwise");
  const capped = new Access(() => "owner", store, "edits");
  capped.chosenLevel = "full";
  assert.equal(capped.chosenLevel, "full");
  assert.equal(capped.level, "edits", "Discord can't raise it past the cap");
  capped.chosenLevel = "read";
  assert.equal(capped.level, "read", "lowering it still works");
  assert.equal(new Access(() => "owner", store, "full").cap, undefined, "full means no cap");
  assert.equal(capLevel("ask", undefined), "ask");
});

test("before the owner is known, nobody is the owner", () => {
  const access = new Access(() => "", new Store(":memory:"));
  assert.equal(access.isOwner(""), false);
  assert.equal(access.canUse("", null), false);
});
