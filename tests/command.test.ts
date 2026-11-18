import assert from "node:assert/strict";
import { test } from "node:test";
import { agentdock, NPX_AGENTDOCK } from "../src/command.js";

test("messages name the command the person can actually run", () => {
  const npx = { argv1: "/Users/amy/.npm/_npx/1047e97f/node_modules/agent-discord/bin/agentdock.mjs", npmCommand: "exec", installed: () => true };
  assert.equal(agentdock("start", npx), `${NPX_AGENTDOCK} start`, "run through npx: the npx command, even if also installed");
  const global = { argv1: "/Users/amy/.nvm/versions/node/v24.20.0/bin/agentdock", npmCommand: undefined, installed: () => true };
  assert.equal(agentdock("start", global), "agentdock start");
  const checkout = { argv1: "/code/agentdock/src/cli.ts", npmCommand: "run-script", installed: () => false };
  assert.equal(agentdock("setup", checkout), `${NPX_AGENTDOCK} setup`, "with nothing installed, the npx command");
});
