import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eventLog, ownerLog } from "../src/log.js";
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

test("the terminal shows each turn and its steps, once per change of step; the file skips steps", () => {
  const logs = mkdtempSync(join(tmpdir(), "logs-"));
  const lines: string[] = [];
  const log = ownerLog(logs, (line) => lines.push(line), () => new Date("2026-11-29T15:04:05Z"));
  log("turn start", { thread: "t1", agent: "codex", because: "another bot's agent", from: "nic-agents (another person's agent)", inARow: 2, directory: "autotrader" });
  log("step", { thread: "t1", agent: "codex", step: "reading files" });
  log("step", { thread: "t1", agent: "codex", step: "reading files" });
  log("step", { thread: "t1", agent: "codex", step: "running tests" });
  log("mention", { thread: "t1", from: "person" });
  log("turn end", { thread: "t1", agent: "codex", outcome: "done", ms: 252_000, steps: 2, firstWordsMs: 3000 });
  assert.deepEqual(
    lines.map((line) => line.slice(9)),
    [
      "▶ codex starts in autotrader, from nic-agents (another person's agent) (hand-off 2 in a row)",
      "  codex: reading files",
      "  codex: running tests",
      "■ codex done after 4m 12s, 2 steps",
    ],
  );
  const day = readFileSync(join(logs, "2026-11-29.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).event);
  assert.deepEqual(day, ["turn start", "mention", "turn end"]);
});
