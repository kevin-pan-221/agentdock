import assert from "node:assert/strict";
import { test } from "node:test";
import { agentNameProblem } from "../src/registry.js";

test("agent names must work as both a role and a webhook name", () => {
  const taken = ["Amy's Codex"];
  assert.equal(agentNameProblem("Kevin's reviewer", taken), undefined);
  assert.match(agentNameProblem("amy's codex", taken) ?? "", /already has that name/);
  assert.match(agentNameProblem("x", taken) ?? "", /2 to 80/);
  assert.match(agentNameProblem("y".repeat(81), taken) ?? "", /2 to 80/);
  assert.match(agentNameProblem("my Discord bot", taken) ?? "", /discord/);
  assert.match(agentNameProblem("@everyone", taken) ?? "", /Leave out/);
  assert.match(agentNameProblem("here", taken) ?? "", /reserved/);
});
