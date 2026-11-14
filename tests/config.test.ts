import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("only the token is required, and empty values count as unset", () => {
  const config = loadConfig({ DISCORD_TOKEN: "x".repeat(70), OWNER_DISCORD_ID: "", GUILD_ID: "", CLAUDE_MODEL: "" });
  assert.equal(config.OWNER_DISCORD_ID, undefined);
  assert.equal(config.CLAUDE_MODEL, undefined);
  assert.deepEqual(config.LOCAL_AGENTS, ["claude", "codex"]);
  assert.equal(config.PORT, 8787);
  assert.deepEqual(loadConfig({ DISCORD_TOKEN: "x".repeat(70), LOCAL_AGENTS: "none" }).LOCAL_AGENTS, []);
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "x".repeat(70), LOCAL_AGENTS: "gpt" }), /LOCAL_AGENTS/);
  assert.deepEqual(loadConfig({ DISCORD_TOKEN: "x".repeat(70), LOCAL_AGENTS: "claude,antigravity" }).LOCAL_AGENTS, ["claude", "antigravity"]);
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "" }), /DISCORD_TOKEN/);
  assert.throws(() => loadConfig({ DISCORD_TOKEN: "x".repeat(70), GUILD_ID: "abc" }), /GUILD_ID/);
});
