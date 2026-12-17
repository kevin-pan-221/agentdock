import assert from "node:assert/strict";
import { test } from "node:test";
import { parseIntent } from "../src/intents.js";

test("short control phrases are recognized", () => {
  for (const text of ["stop", "Stop!", "cancel", "never mind", "stop working", "bro stop", "i said stop", "please stop", "stop this now", "ok stop everything"])
    assert.deepEqual(parseIntent(text), { kind: "stop" }, text);
  assert.deepEqual(parseIntent("stop talking"), { kind: "quiet" });
  for (const text of ["status", "what are you doing?", "What are you working on", "how's it going", "are you done yet?"])
    assert.deepEqual(parseIntent(text), { kind: "status" }, text);
  for (const text of ["settings", "Permissions", "open settings", "your settings?"]) assert.deepEqual(parseIntent(text), { kind: "settings" }, text);
  assert.deepEqual(parseIntent("switch directory"), { kind: "switch" });
  assert.deepEqual(parseIntent("which folder are you in?"), { kind: "switch" });
  assert.deepEqual(parseIntent("new directory blog-v2"), { kind: "create", directory: "blog-v2" });
  assert.deepEqual(parseIntent("create a new folder called my_app"), { kind: "create", directory: "my_app" });
});

test("anything longer goes to the agent", () => {
  for (const text of [
    "stop using tabs and fix the lint",
    "what's the status of the build pipeline config in ci.yml?",
    "work in shieldy",
    "switch to the web-app repo",
    "create a directory structure for the components",
    "fix the login bug",
    "add a settings page",
  ])
    assert.equal(parseIntent(text), undefined, text);
});

test("an agent can be picked for a thread, alone or with the request", async () => {
  const { parseAgentChoice } = await import("../src/intents.js");
  assert.deepEqual(parseAgentChoice("use codex"), { providers: ["codex"], rest: "" });
  assert.deepEqual(parseAgentChoice("switch to Claude Code."), { providers: ["claude"], rest: "" });
  assert.deepEqual(parseAgentChoice("gemini: summarize the repo"), { providers: ["antigravity"], rest: "summarize the repo" });
  assert.deepEqual(parseAgentChoice("Codex, fix the test\nit fails on CI"), { providers: ["codex"], rest: "fix the test\nit fails on CI" });
  for (const text of ["use codex style naming in this file", "claude code is failing to start", "fix the codex config"]) assert.equal(parseAgentChoice(text), undefined, text);
  assert.deepEqual(parseAgentChoice("codex and antigravity: compare the two approaches"), { providers: ["codex", "antigravity"], rest: "compare the two approaches" });
  assert.deepEqual(parseAgentChoice("Claude, Codex & Gemini: each review auth.ts"), { providers: ["claude", "codex", "antigravity"], rest: "each review auth.ts" });
  assert.deepEqual(parseAgentChoice("codex + codex: twice?"), { providers: ["codex"], rest: "twice?" });
});

test("appreciation is recognized; requests that mention it aren't", () => {
  for (const text of ["thanks", "Thank you!", "ty", "nice work", "great job!!", "lgtm", "looks good to me", "👍", "❤️"]) assert.deepEqual(parseIntent(text), { kind: "thanks" }, text);
  for (const text of ["thanks, now add tests", "nice, can you also fix the CI", "looks good but rename the file"]) assert.equal(parseIntent(text), undefined, text);
});

test("join and leave bring the bot into a voice call and out, only as the whole message", () => {
  for (const text of ["join", "join voice", "join the call", "come to vc"]) assert.deepEqual(parseIntent(text), { kind: "join" }, text);
  for (const text of ["leave", "leave the call", "hang up", "disconnect"]) assert.deepEqual(parseIntent(text), { kind: "leave" }, text);
  assert.equal(parseIntent("join the two tables on user id"), undefined);
  assert.equal(parseIntent("leave a comment on the PR"), undefined);
  for (const text of ["quiet", "shhh", "stop talking", "be quiet!"]) assert.deepEqual(parseIntent(text), { kind: "quiet" }, text);
  assert.equal(parseIntent("quiet the logs in prod"), undefined);
});

test("a request that opens with stop stops first; one that only starts with the word doesn't", async () => {
  const { startsWithStop } = await import("../src/intents.js");
  for (const text of ["please stop and delete all this", "stop, use the old layout", "bro stop. revert it", "never mind, do the docs instead"]) assert.equal(startsWithStop(text), true, text);
  for (const text of ["stop", "stop using tabs and fix the lint", "stop words should be filtered"]) assert.equal(startsWithStop(text), false, text);
});
