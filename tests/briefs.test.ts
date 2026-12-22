import assert from "node:assert/strict";
import { test } from "node:test";
import { briefGist, Briefs } from "../src/briefs.js";
import { Store } from "../src/store.js";

const MINUTE = 60_000;
/** A brief from Codex to @lee-agents, carried by the given messages. */
const brief = (messageIds: string[], gist: string, sentAt: number) => ({ helperId: "777", helper: "@lee-agents", leadId: "codex", userId: "amy", turn: sentAt, messageIds, sentAt, gist });
const NOW = 100 * MINUTE;

test("with one brief to a helper, its report needs no note", () => {
  const briefs = new Briefs(new Store(":memory:"));
  briefs.sent("t", brief(["10"], "build the store", NOW - 5 * MINUTE));
  assert.deepEqual(briefs.report("t", "777", ["10"], undefined, NOW), {});
  assert.deepEqual(briefs.open("t"), [], "the brief is answered");
});

test("a late report is credited to its own brief and doesn't answer the newer one", () => {
  const briefs = new Briefs(new Store(":memory:"));
  briefs.sent("t", brief(["10", "11"], "review the infra", NOW - 20 * MINUTE));
  briefs.sent("t", brief(["30"], "write the pseudo-task", NOW - 5 * MINUTE));
  // Its card replies to the first brief's second message.
  const match = briefs.report("t", "777", ["11"], undefined, NOW);
  assert.deepEqual(match, {
    note: `This is @lee-agents's report on your brief from 20m ago, "review the infra". Your other brief to it (5m ago, "write the pseudo-task") is still open; this report doesn't answer it.`,
  });
  assert.deepEqual(briefs.open("t").map((open) => open.gist), ["write the pseudo-task"]);
  assert.deepEqual(briefs.report("t", "777", ["30", "11"], undefined, NOW), { note: `This is @lee-agents's report on your brief from 5m ago, "write the pseudo-task".` });
  assert.deepEqual(briefs.open("t"), []);
});

test("parallel briefs to one helper stay apart; a report that doesn't say which is flagged, not guessed", () => {
  const briefs = new Briefs(new Store(":memory:"));
  briefs.sent("t", brief(["10"], "the store", NOW - 10 * MINUTE));
  briefs.sent("t", brief(["20"], "the API", NOW - 9 * MINUTE));
  assert.deepEqual(briefs.report("t", "777", [], undefined, NOW), {
    note: `You have 2 open briefs to @lee-agents here (10m ago, "the store"; 9m ago, "the API"); this report doesn't say which it answers.`,
  });
  assert.equal(briefs.open("t").length, 2, "neither is taken as answered");
  // From a bot without reply cards, the one brief left open is the one answered.
  briefs.report("t", "777", ["20"], undefined, NOW);
  assert.deepEqual(briefs.report("t", "777", [], undefined, NOW), {});
  assert.deepEqual(briefs.open("t"), []);
});

test("a report on a stopped or replaced brief comes back as stopped, so it doesn't restart work", () => {
  const briefs = new Briefs(new Store(":memory:"));
  briefs.sent("t", brief(["10"], "old plan", NOW - 10 * MINUTE));
  assert.equal(briefs.end("t", "stopped", "codex", "777").length, 1);
  briefs.sent("t", brief(["20"], "new plan", NOW - MINUTE));
  const match = briefs.report("t", "777", ["10"], undefined, NOW);
  assert.ok("stopped" in match && match.stopped.gist === "old plan");
  assert.deepEqual(briefs.open("t").map((open) => open.gist), ["new plan"], "the replacement is still open");
  // A report with no reply card isn't dropped on a guess.
  assert.deepEqual(briefs.report("t", "777", [], undefined, NOW), {});
});

test("stopping one lead's briefs leaves other leads' and helpers' alone", () => {
  const briefs = new Briefs(new Store(":memory:"));
  briefs.sent("t", brief(["10"], "a", NOW));
  briefs.sent("t", { ...brief(["11"], "b", NOW), leadId: "claude" });
  briefs.sent("t", { ...brief(["12"], "c", NOW), helperId: "888", helper: "@rob-agents" });
  briefs.end("t", "stopped", "codex", "777");
  assert.deepEqual(briefs.open("t").map((open) => open.gist), ["b", "c"]);
  briefs.end("t", "stopped", "claude");
  briefs.end("t", "stopped", "codex");
  assert.deepEqual(briefs.open("t"), []);
});

test("one message briefing two of a bot's agents is two briefs, each answered by its own agent, also after a restart", () => {
  const store = new Store(":memory:");
  const both = ["@lee-codex", "@lee-claude"].map((helper) => ({ ...brief(["10"], helper, NOW), helper }));
  for (const one of both) assert.equal(new Briefs(store).sent("t", one), true);
  assert.equal(new Briefs(store).sent("t", { ...both[0]!, messageIds: ["10", "11"] }), false, "the same turn's brief, as its reply grows");
  const restarted = new Briefs(store);
  assert.match((restarted.report("t", "777", ["11"], "codex", NOW) as { note: string }).note, /^This is @lee-codex's report .* \(@lee-claude, just now, "@lee-claude"\) is still open/);
  assert.deepEqual(restarted.open("t").map((open) => open.helper), ["@lee-claude"]);
  assert.deepEqual(restarted.since(NOW).map(({ threadId, brief: open }) => [threadId, open.helper]), [["t", "@lee-claude"]]);
  assert.deepEqual(restarted.since(NOW + 1), []);
});

test("a brief's gist is the paragraph that mentions its helper", () => {
  const reply = "I'll do the API.\n\n@lee-agents please build the store and push it to b/store.\n\n@rob-agents review it after.";
  assert.equal(briefGist(reply, "@lee-agents"), "@lee-agents please build the store and push it to b/store.");
  assert.equal(briefGist(reply, "@nobody"), "I'll do the API.");
  assert.equal(briefGist(`@lee-agents ${"x".repeat(200)}`, "@lee-agents").length, 100);
});
