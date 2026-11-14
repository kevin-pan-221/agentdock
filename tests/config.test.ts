import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("only the token is required, and empty values count as unset", () => {
  const config = loadConfig({ DISCORD_TOKEN: "x".repeat(70), OWNER_DISCORD_ID: "", GUILD_ID: "", AGENTDOCK_COMMAND: "" });
  assert.equal(config.OWNER_DISCORD_ID, undefined);
  assert.equal(config.AGENTDOCK_COMMAND, undefined);
  assert.equal(config.DATA_DIR, ".data");
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "" }), /DISCORD_TOKEN/);
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "x".repeat(70), GUILD_ID: "abc" }), /GUILD_ID/);
});
