import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_DIRECTORY } from "../src/directories.js";
import { spokenApproval, spokenOutcome, spokenQuestions } from "../src/voice/lines.js";

test("approvals are read out as what the agent wants to do, with secrets masked and long details cut", () => {
  assert.equal(spokenApproval("Codex", "agentdock", { title: "Run a command", kind: "command", detail: "`git status`" }), "Codex wants to run git status in agentdock. Yes, no, or always?");
  assert.equal(spokenApproval("Claude Code", NO_DIRECTORY, { title: "Change a file", kind: "edit", detail: "src/auth.ts" }), "Claude Code wants to change src/auth.ts. Yes, no, or always?");
  assert.equal(spokenApproval("Codex", "web", { title: "Fetch a web page", kind: "other", detail: "https://example.com" }), "Codex wants to fetch a web page: https://example.com in web. Yes, no, or always?");
  const secret = spokenApproval("Codex", "web", { title: "Run a command", kind: "command", detail: "curl -H 'Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789' api" });
  assert.equal(secret.includes("ghp_abcdefghij"), false, secret);
  const long = spokenApproval("Codex", "web", { title: "Run a command", kind: "command", detail: `npm run build && ${"node scripts/check.js ".repeat(10)}` });
  assert.match(long, /^Codex wants to run npm run build && node scripts\/check\.js .*, and so on in web\. Yes, no, or always\?$/);
  assert.ok(long.length < 160, long);
});

test("questions are read out with their options by number, as they're answered in the thread", () => {
  const pick = (question: string, labels: string[], multiSelect = false) => ({ id: "0", header: "", question, options: labels.map((label) => ({ label, description: "" })), multiSelect });
  assert.equal(spokenQuestions("Claude Code", [pick("Which database?", ["Postgres", "SQLite"])]), "Claude Code asks: Which database? one, Postgres. two, SQLite.");
  assert.equal(
    spokenQuestions("Codex", [pick("Which **checks** should run?", ["Lint", "Tests"], true), pick("Where?", ["here"])]),
    "Codex asks: Which checks should run? one, Lint. two, Tests. Pick any. And 1 more question in the thread.",
  );
});

test("outcomes say who and where, never what the agent wrote", () => {
  assert.equal(spokenOutcome("Codex", "shieldy-web", "done"), "Codex is done in shieldy web.");
  assert.equal(spokenOutcome("Antigravity", NO_DIRECTORY, "failed"), "Antigravity couldn't finish.");
});
