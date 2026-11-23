import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eventLog, threadLogPath } from "../src/log.js";
import { registerSecret } from "../src/secrets.js";

test("events go to the day's log and, for a thread with a directory, to a git-ignored log its agents can read", () => {
  const logs = mkdtempSync(join(tmpdir(), "logs-"));
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  const log = eventLog(logs, (threadId) => (threadId === "t1" ? repo : undefined), () => new Date("2026-11-23T21:13:00Z"));
  registerSecret("sekret-value-123456");
  log("turn start", { thread: "t1", agent: "codex", because: "a person", note: "sekret-value-123456" });
  log("start", { version: "AgentDock abc1234" });
  log("mention", { thread: "elsewhere" });
  const day = readFileSync(join(logs, "2026-11-23.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(day.map((event) => event.event), ["turn start", "start", "mention"]);
  assert.equal(day[0].at, "2026-11-23T21:13:00.000Z");
  assert.doesNotMatch(JSON.stringify(day), /sekret-value-123456/, "secrets are masked");
  const thread = readFileSync(threadLogPath(repo, "t1"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(thread.map((event) => event.event), ["turn start"], "only that thread's events");
  assert.equal(readFileSync(join(repo, ".agentdock", ".gitignore"), "utf8"), "*\n");
  assert.deepEqual(readdirSync(join(repo, ".agentdock", "log")), ["t1.jsonl"]);
});

test("a log that can't be written never breaks the bot", () => {
  const log = eventLog("/dev/null/nope", () => "/dev/null/also-nope");
  assert.doesNotThrow(() => log("turn start", { thread: "t1" }));
});
