import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AntigravityRunner, antigravitySignedIn, bounded, needsVerifying, type AntigravityRuntime } from "../src/agents/antigravity.js";
import type { ApprovalRequest, TurnHandlers } from "../src/agents/types.js";

/** The runner launches a binary, so wrap the fake in an executable script. */
function fakeRuntime(env = ""): { runtime: AntigravityRuntime; home: string } {
  const folder = mkdtempSync(join(tmpdir(), "agy-"));
  const script = fileURLToPath(new URL("./fixtures/fake-antigravity.mjs", import.meta.url));
  const executable = join(folder, "agy_acp_server.par");
  writeFileSync(executable, `#!/bin/sh\n${env} exec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(executable, 0o755);
  return { runtime: { executable, harness: join(folder, "localharness_external") }, home: join(folder, "home") };
}

function recorder(decision: "allow" | "allow_for_task" | "deny") {
  const log = { text: "", activity: [] as string[], approvals: [] as ApprovalRequest[] };
  const handlers: TurnHandlers = {
    onText: (delta) => void (log.text += delta),
    onActivity: (line) => void log.activity.push(line),
    approve: async (request) => (log.approvals.push(request), decision),
    ask: async () => ({}),
  };
  return { log, handlers };
}

test("AntigravityRunner streams a turn and answers permission requests with the matching option", async () => {
  const { runtime, home } = fakeRuntime();
  const runner = new AntigravityRunner(runtime, home);
  try {
    const { log, handlers } = recorder("allow_for_task");
    // The saved session is gone, so it starts a new one.
    const result = await runner.runTurn({ sessionId: "old", cwd: tmpdir(), prompt: "go", handlers, signal: new AbortController().signal });
    assert.deepEqual(result, { status: "completed", sessionId: "s1" });
    assert.equal(log.text, "Looking.\n\npicked=always");
    assert.deepEqual(log.activity, ["Run ls", "Read `/work/game/src/a.ts`"], "a file step names the file, which its title leaves out");
    assert.deepEqual(log.approvals, [{ title: "Run a command", kind: "command", detail: "ls -la" }]);

    const denied = recorder("deny");
    await runner.runTurn({ sessionId: "s1", cwd: tmpdir(), prompt: "again", handlers: denied.handlers, signal: new AbortController().signal });
    assert.match(denied.log.text, /picked=no$/);
  } finally {
    await runner.close();
  }
});

test("AntigravityRunner says to sign in instead of waiting for a browser", async () => {
  const { runtime, home } = fakeRuntime("FAKE_SIGNED_OUT=1");
  const runner = new AntigravityRunner(runtime, home);
  const { handlers } = recorder("deny");
  const result = await runner.runTurn({ sessionId: null, cwd: tmpdir(), prompt: "go", handlers, signal: new AbortController().signal });
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /agentdock login antigravity/);
  assert.equal(antigravitySignedIn(home), false);
  await runner.close();
});

test("AntigravityRunner explains when the runtime isn't installed", async () => {
  const runner = new AntigravityRunner(undefined, mkdtempSync(join(tmpdir(), "agy-")));
  const { handlers } = recorder("deny");
  const result = await runner.runTurn({ sessionId: null, cwd: tmpdir(), prompt: "go", handlers, signal: new AbortController().signal });
  assert.match(result.error ?? "", /agentdock install antigravity/);
});

test("AntigravityRunner lists models, grouped ones included, and sets a turn's model", async () => {
  const { runtime, home } = fakeRuntime();
  const runner = new AntigravityRunner(runtime, home);
  try {
    assert.deepEqual(await runner.models(), [
      { value: "gemini-3-pro", label: "Gemini 3 Pro", isDefault: true },
      { value: "claude-opus", label: "Claude Opus", isDefault: false },
    ]);
    const { log, handlers } = recorder("allow");
    await runner.runTurn({ sessionId: null, cwd: tmpdir(), prompt: "go", model: "claude-opus", handlers, signal: new AbortController().signal });
    assert.match(log.text, /^\[claude-opus\] Looking\./);
  } finally {
    await runner.close();
  }
});

test("AntigravityRunner reads models from runtimes that list them the older way", async () => {
  const { runtime, home } = fakeRuntime("FAKE_LEGACY_MODELS=1");
  const runner = new AntigravityRunner(runtime, home);
  try {
    assert.deepEqual(await runner.models(), [
      { value: "flash-high", label: "Flash (High)", isDefault: true },
      { value: "flash-low", label: "Flash (Low)", isDefault: false },
    ]);
  } finally {
    await runner.close();
  }
});

test("a stop while Antigravity is still opening a session ends the turn right away", async () => {
  const { runtime, home } = fakeRuntime("FAKE_STALL=1");
  const runner = new AntigravityRunner(runtime, home);
  const { handlers } = recorder("deny");
  const stop = new AbortController();
  try {
    const turn = runner.runTurn({ sessionId: null, cwd: tmpdir(), prompt: "go", handlers, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop.abort();
    assert.deepEqual(await turn, { status: "interrupted", sessionId: null });
  } finally {
    await runner.close();
  }
});

test("bounded gives up on a stuck request after its time, or as soon as it's stopped", async () => {
  const never = new Promise<never>(() => {});
  // bounded's own timer is unref'd so it never holds up shutdown; this holds the test open instead.
  const alive = setTimeout(() => {}, 1_000);
  await assert.rejects(bounded(never, 20, "open a session"), /didn't open a session within 0s/);
  clearTimeout(alive);
  const stop = new AbortController();
  const stopped = bounded(never, 60_000, "start", stop.signal);
  stop.abort();
  await assert.rejects(stopped, /Stopped/);
  assert.equal(await bounded(Promise.resolve(7), 20, "start"), 7);
});

test("Google's verify-your-account reply is recognized, with its link", () => {
  const text = "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue?plt=x&flowName=GlifWebSignIn";
  assert.deepEqual(needsVerifying(text), { link: "https://accounts.google.com/v3/signin/continue?plt=x&flowName=GlifWebSignIn" });
  assert.equal(needsVerifying("I checked how we verify your account in the signup flow."), undefined);
});
