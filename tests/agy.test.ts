import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AgyCliRunner, findAgy } from "../src/agents/agy.js";
import type { ApprovalDecision, ApprovalRequest, Ceiling, TurnHandlers } from "../src/agents/types.js";

/** The runner launches a command, so wrap the fake in an executable script. */
function fakeAgy(env = ""): string {
  const folder = mkdtempSync(join(tmpdir(), "agy-cli-"));
  const script = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));
  const executable = join(folder, "agy");
  writeFileSync(executable, `#!/bin/sh\n${env} exec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(executable, 0o755);
  return executable;
}

function recorder(decision: ApprovalDecision) {
  const log = { text: "", activity: [] as string[], approvals: [] as ApprovalRequest[] };
  const handlers: TurnHandlers = {
    onText: (delta) => void (log.text += delta),
    onActivity: (line) => void log.activity.push(line),
    approve: async (request) => (log.approvals.push(request), decision),
    ask: async () => ({}),
  };
  return { log, handlers };
}

const turn = (runner: AgyCliRunner, prompt: string, handlers: TurnHandlers, sessionId: string | null = null, ceiling: Ceiling = "full") =>
  runner.runTurn({ sessionId, cwd: tmpdir(), prompt, handlers, ceiling, signal: new AbortController().signal });

test("AgyCliRunner streams a turn and keeps the conversation ID", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const { log, handlers } = recorder("deny");
  assert.deepEqual(await turn(runner, "hi", handlers), { status: "completed", sessionId: "c1" });
  assert.equal(log.text, "hello");
  assert.deepEqual(log.approvals, []);
});

test("AgyCliRunner asks after agy refuses a command and carries on when approved", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const { log, handlers } = recorder("allow");
  assert.deepEqual(await turn(runner, "run it", handlers, "c7"), { status: "completed", sessionId: "c7" });
  assert.equal(log.approvals.length, 1);
  assert.equal(log.approvals[0]?.kind, "command");
  assert.equal(log.approvals[0]?.detail, "ls -la");
  assert.equal(log.text, "blocked\n\ndone");
  assert.deepEqual(log.activity, ["Running `ls -la`"]);

  // A plain approval lasts one step; the next turn asks again.
  const again = recorder("deny");
  await turn(runner, "run it", again.handlers, "c7");
  assert.equal(again.log.approvals.length, 1);
});

test("AgyCliRunner remembers approve-for-task per conversation", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  await turn(runner, "run it", recorder("allow_for_task").handlers, "c8");
  const next = recorder("deny");
  assert.equal((await turn(runner, "run it", next.handlers, "c8")).status, "completed");
  assert.deepEqual(next.log.approvals, []);
  assert.equal(next.log.text, "hello");
});

test("AgyCliRunner allows only file changes when only a file change was refused", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const { log, handlers } = recorder("allow");
  await turn(runner, "edit notes", handlers);
  assert.equal(log.approvals[0]?.kind, "edit");
  assert.match(log.approvals[0]?.reason ?? "", /change files/);
  assert.equal(log.text, "blocked\n\ndone");
});

test("AgyCliRunner names a refusal listed only in agy's result by its tool call", async () => {
  const runner = new AgyCliRunner(fakeAgy("FAKE_AGY_QUIET_REFUSAL=1"));
  const { log, handlers } = recorder("allow");
  await turn(runner, "edit notes", handlers);
  assert.equal(log.approvals[0]?.kind, "edit");
  assert.equal(log.approvals[0]?.detail, "/w/notes.md");
});

test("AgyCliRunner leaves refusals alone at read only and when denied", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const readOnly = recorder("allow");
  assert.equal((await turn(runner, "run it", readOnly.handlers, null, "read")).status, "completed");
  assert.deepEqual(readOnly.log.approvals, []);
  assert.equal(readOnly.log.text, "blocked");

  const denied = recorder("deny");
  await turn(runner, "run it", denied.handlers);
  assert.equal(denied.log.text, "blocked");
});

test("AgyCliRunner reports agy's error when it exits without a result", async () => {
  const runner = new AgyCliRunner(fakeAgy("FAKE_AGY_FAIL=1"));
  const result = await turn(runner, "hi", recorder("deny").handlers);
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /not logged into Antigravity/);
});

test("AgyCliRunner passes the model and lists models", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const { log, handlers } = recorder("deny");
  await runner.runTurn({ sessionId: null, cwd: tmpdir(), prompt: "hi", model: "claude-opus", handlers, signal: new AbortController().signal });
  // Separate replies (step 0, then step 3) become separate paragraphs.
  assert.equal(log.text, "model=claude-opus \n\nhello");
  assert.deepEqual(await runner.models(), [
    { value: "gemini-flash", label: "Gemini Flash" },
    { value: "claude-opus", label: "Claude Opus (Thinking)" },
  ]);
});

test("AgyCliRunner stops when the turn is stopped", async () => {
  const runner = new AgyCliRunner(fakeAgy());
  const stop = new AbortController();
  stop.abort();
  const result = await runner.runTurn({ sessionId: "c2", cwd: tmpdir(), prompt: "hi", handlers: recorder("deny").handlers, signal: stop.signal });
  assert.deepEqual(result, { status: "interrupted", sessionId: "c2" });
});

test("findAgy prefers the runtime when its folder is given, unless agy's path is too", () => {
  const agy = fakeAgy();
  assert.equal(findAgy({ agyPath: agy }), agy);
  assert.equal(findAgy({ agyPath: agy, antigravityPath: "/runtime" }), agy);
  assert.equal(findAgy({ antigravityPath: "/runtime" }), undefined);
});
