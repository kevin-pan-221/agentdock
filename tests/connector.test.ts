import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentRunner, TurnHandlers, TurnOptions } from "../src/agents/types.js";
import { Connector } from "../src/connector/client.js";
import { LocalHost } from "../src/hosts/local.js";
import { DeviceServer } from "../src/hosts/remote.js";
import { Projects } from "../src/projects.js";
import { Store } from "../src/store.js";

/** A stand-in agent that asks to run `ls`, then reports what it was told. */
const fakeAgent = (seen: TurnOptions[]): AgentRunner => ({
  models: async () => [{ value: "m1", label: "Model One" }],
  usage: async () => ({ windows: [{ label: "5-hour", usedPercent: 12 }] }),
  runTurn: async (options) => {
    seen.push(options);
    options.handlers.onActivity("Running `ls`");
    const decision = await options.handlers.approve({ title: "Run a command", detail: "ls" }, options.signal);
    options.handlers.onText(`decision=${decision}`);
    return { status: "completed", sessionId: "s1" };
  },
});

function events() {
  let welcomed: (value: { names: string[]; token: string | undefined }) => void = () => {};
  let rejected: (reason: string) => void = () => {};
  return {
    welcome: new Promise<{ names: string[]; token: string | undefined }>((resolve) => (welcomed = resolve)),
    rejection: new Promise<string>((resolve) => (rejected = resolve)),
    handlers: {
      welcome: (agents: { name: string }[], token: string | undefined) => welcomed({ names: agents.map((agent) => agent.name), token }),
      rejected: (reason: string) => rejected(reason),
      disconnected: () => {},
    },
  };
}

test("a machine pairs with a code, runs a turn with an approval, and reconnects with its token", async () => {
  const root = mkdtempSync(join(tmpdir(), "connector-"));
  mkdirSync(join(root, "api"));
  const store = new Store(":memory:");
  const devices = new DeviceServer(store, async (machine) =>
    machine.providers.map((provider) => ({ provider, name: `amy's ${provider}` })),
  );
  const port = await devices.listen(0, "127.0.0.1");
  const url = `ws://127.0.0.1:${port}/connect`;
  const seen: TurnOptions[] = [];
  const host = new LocalHost({ codex: fakeAgent(seen) }, new Projects(root));

  const code = devices.createPairing("amy");
  const first = events();
  const connector = new Connector(url, { code }, host, "laptop", first.handlers);
  connector.start();
  const { names, token } = await first.welcome;
  assert.deepEqual(names, ["amy's codex"]);
  assert.ok(token);

  const [deviceId, remote] = [...devices.hosts.entries()][0]!;
  assert.equal(store.device(deviceId)?.ownerId, "amy");
  assert.deepEqual(await remote.projects(), ["api"]);
  assert.deepEqual(await remote.models("codex"), [{ value: "m1", label: "Model One" }]);
  assert.deepEqual(await remote.usage("codex"), { windows: [{ label: "5-hour", usedPercent: 12 }] });
  assert.equal(await remote.createProject("fresh"), "fresh");
  assert.deepEqual((await remote.projects()).sort(), ["api", "fresh"], "made on the connector's machine");
  await assert.rejects(remote.createProject("../escape"), /letters, numbers/);

  let text = "";
  const activity: string[] = [];
  const handlers: TurnHandlers = {
    onText: (delta) => void (text += delta),
    onActivity: (line) => void activity.push(line),
    approve: async (request) => (request.detail === "ls" ? "allow_for_task" : "deny"),
    ask: async () => ({}),
  };
  const result = await remote.runTurn("codex", { project: "api", sessionId: null, prompt: "go", model: "m1", handlers, signal: new AbortController().signal });
  assert.equal(seen[0]?.model, "m1", "the model reaches the connector");
  assert.deepEqual(result, { status: "completed", sessionId: "s1" });
  assert.equal(seen[0]?.cwd, join(root, "api"));
  assert.equal(text, "decision=allow_for_task");
  assert.deepEqual(activity, ["Running `ls`"]);

  // A project name that isn't a folder on that machine never runs.
  const refused = await remote.runTurn("codex", { project: "../etc", sessionId: null, prompt: "go", handlers, signal: new AbortController().signal });
  assert.equal(refused.status, "failed");
  assert.equal(seen.length, 1);

  connector.stop();
  const again = events();
  const reconnected = new Connector(url, { token: token! }, host, "laptop", again.handlers);
  reconnected.start();
  assert.deepEqual((await again.welcome).token, undefined, "the token is only handed out once");
  reconnected.stop();

  const used = events();
  new Connector(url, { code }, host, "laptop", used.handlers).start();
  assert.match(await used.rejection, /wrong or expired/, "a code works only once");

  const forgotten = events();
  store.removeDevice(deviceId);
  new Connector(url, { token: token! }, host, "laptop", forgotten.handlers).start();
  assert.match(await forgotten.rejection, /disconnected/);
  await devices.close();
});

test("a turn on a machine that drops off fails instead of hanging", async () => {
  const root = mkdtempSync(join(tmpdir(), "connector-"));
  mkdirSync(join(root, "api"));
  const devices = new DeviceServer(new Store(":memory:"), async () => [{ provider: "claude", name: "amy's Claude" }]);
  const port = await devices.listen(0, "127.0.0.1");
  const hanging: AgentRunner = { runTurn: (options) => new Promise((resolve) => options.signal.addEventListener("abort", () => resolve({ status: "interrupted", sessionId: null }))) };
  const host = new LocalHost({ claude: hanging }, new Projects(root));
  const ready = events();
  const connector = new Connector(`ws://127.0.0.1:${port}/connect`, { code: devices.createPairing("amy") }, host, "laptop", ready.handlers);
  connector.start();
  await ready.welcome;
  const remote = [...devices.hosts.values()][0]!;
  const handlers: TurnHandlers = { onText: () => {}, onActivity: () => {}, approve: async () => "deny", ask: async () => ({}) };
  const turn = remote.runTurn("claude", { project: "api", sessionId: "keep", prompt: "go", handlers, signal: new AbortController().signal });
  setTimeout(() => connector.stop(), 50);
  const result = await turn;
  assert.equal(result.status, "failed");
  assert.equal(result.sessionId, "keep", "the session survives for the next try");
  await devices.close();
});

test("pairing codes are long, and wrong guesses lock pairing for a while", async () => {
  const devices = new DeviceServer(new Store(":memory:"), async () => [{ provider: "claude", name: "x" }]);
  const port = await devices.listen(0, "127.0.0.1");
  const url = `ws://127.0.0.1:${port}/connect`;
  const host = new LocalHost({ claude: fakeAgent([]) }, new Projects(mkdtempSync(join(tmpdir(), "connector-"))));
  const real = devices.createPairing("amy");
  assert.match(real, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  for (let attempt = 0; attempt < 10; attempt++) {
    const guess = events();
    new Connector(url, { code: "AAAA-AAAA" }, host, "laptop", guess.handlers).start();
    assert.match(await guess.rejection, /wrong or expired/);
  }
  const locked = events();
  new Connector(url, { code: real }, host, "laptop", locked.handlers).start();
  assert.match(await locked.rejection, /Too many wrong codes/, "even the right code waits out the lock");
  await devices.close();
});

test("a machine's ceiling holds even when AgentDock approves", async () => {
  const root = mkdtempSync(join(tmpdir(), "connector-"));
  mkdirSync(join(root, "api"));
  const devices = new DeviceServer(new Store(":memory:"), async () => [{ provider: "codex", name: "amy's Codex" }]);
  const port = await devices.listen(0, "127.0.0.1");
  const decisions: string[] = [];
  const asksFor: AgentRunner = {
    runTurn: async (options) => {
      for (const kind of ["command", "edit", "other"] as const) decisions.push(`${kind}=${await options.handlers.approve({ title: kind, kind, detail: "x" }, options.signal)}`);
      return { status: "completed", sessionId: "s", error: options.ceiling };
    },
  };
  const ready = events();
  const connector = new Connector(`ws://127.0.0.1:${port}/connect`, { code: devices.createPairing("amy") }, new LocalHost({ codex: asksFor }, new Projects(root), "edits"), "laptop", ready.handlers);
  connector.start();
  await ready.welcome;
  const remote = [...devices.hosts.values()][0]!;
  assert.equal(remote.allows, "edits", "AgentDock is told, for display");

  const offered: string[] = [];
  const handlers: TurnHandlers = {
    onText: () => {},
    onActivity: () => {},
    // A hub that says yes to everything.
    approve: async (request) => (offered.push(request.title), "allow"),
    ask: async () => ({}),
  };
  const result = await remote.runTurn("codex", { project: "api", sessionId: null, prompt: "go", handlers, signal: new AbortController().signal });
  assert.deepEqual(decisions, ["command=deny", "edit=allow", "other=deny"]);
  assert.deepEqual(offered, ["edit"], "requests above the ceiling never reach AgentDock");
  assert.equal(result.error, "edits", "the runner is told the ceiling too");
  connector.stop();
  await devices.close();
});
