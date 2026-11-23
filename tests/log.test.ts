import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eventLog } from "../src/log.js";
import { registerSecret } from "../src/secrets.js";

test("events go to the day's log on this machine, masked", () => {
  const logs = mkdtempSync(join(tmpdir(), "logs-"));
  const log = eventLog(logs, () => new Date("2026-11-23T21:13:00Z"));
  registerSecret("sekret-value-123456");
  log("turn start", { thread: "t1", agent: "codex", because: "a person", note: "sekret-value-123456" });
  log("start", { version: "AgentDock abc1234" });
  const day = readFileSync(join(logs, "2026-11-23.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(day.map((event) => event.event), ["turn start", "start"]);
  assert.equal(day[0].at, "2026-11-23T21:13:00.000Z");
  assert.doesNotMatch(JSON.stringify(day), /sekret-value-123456/);
});

test("a log that can't be written never breaks the bot", () => {
  assert.doesNotThrow(() => eventLog("/dev/null/nope")("turn start", { thread: "t1" }));
});
