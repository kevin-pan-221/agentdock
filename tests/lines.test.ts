import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_DIRECTORY } from "../src/directories.js";
import { spokenApproval, spokenFailure, spokenLines, spokenQuestions, withoutVoiceTags } from "../src/voice/lines.js";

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

test("a failure says who and where, never what the agent wrote", () => {
  assert.equal(spokenFailure("Codex", "shieldy-web"), "Codex couldn't finish in shieldy web.");
  assert.equal(spokenFailure("Antigravity", NO_DIRECTORY), "Antigravity couldn't finish.");
});

test("an agent's 🔊 lines are what's heard: outside code, without markdown, links or secrets", () => {
  const reply = [
    "Here's what I found.",
    "🔊 The build fails on **Node 20**; see https://github.com/acme/web/issues/4.",
    "- 🔊 Should I bump it?",
    "```",
    "🔊 not this, it's code",
    "```",
    "🔊 token ghp_abcdefghijklmnopqrstuvwxyz0123456789 is wrong",
    "🔊",
  ].join("\n");
  const lines = spokenLines("Codex", reply).map(({ line }) => line);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "Codex: The build fails on Node 20; see a link");
  assert.equal(lines[1], "Codex: Should I bump it?");
  assert.equal(lines[2]!.includes("ghp_abcdefghij"), false, lines[2]);
  assert.ok(spokenLines("Codex", `🔊 ${"word ".repeat(400)}`)[0]!.line.length < 1250);
  assert.deepEqual(spokenLines("Codex", "No marker here."), []);
});

test("a 🔊 paragraph is heard whole, up to the next blank line, and what follows it isn't", () => {
  const reply = "🔊 Dear Bubby,\nthe dining hall is an hour away.\n- DashPass is paid for.\n\nThe rest is for the thread.\n🔊\n";
  assert.deepEqual(spokenLines("Antigravity", reply), [{ line: "Antigravity: Dear Bubby, the dining hall is an hour away. DashPass is paid for." }]);
  assert.deepEqual(spokenLines("Codex", "🔊 Before the code.\n```\nnot this\n```"), [{ line: "Codex: Before the code." }]);
});

test("a tag after 🔊 picks the voice, and comes out of the thread's text", () => {
  const reply = "🔊[en-gb] Cheers, it's pushed.\n\n🔊 [ZH] Lock in on the ski trip.\n\n🔊 Plain.\n\n🔊[klingon] Not a tag.";
  assert.deepEqual(spokenLines("Codex", reply), [
    { line: "Codex: Cheers, it's pushed.", voice: "en-GB" },
    { line: "Codex: Lock in on the ski trip.", voice: "zh" },
    { line: "Codex: Plain." },
    { line: "Codex: [klingon] Not a tag." },
  ]);
  assert.equal(withoutVoiceTags(reply), "🔊 Cheers, it's pushed.\n\n🔊 Lock in on the ski trip.\n\n🔊 Plain.\n\n🔊[klingon] Not a tag.");
});
