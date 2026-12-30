import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeRunner } from "../src/agents/claude.js";
import { CodexAppServer, CodexRunner } from "../src/agents/codex.js";
import type { ApprovalRequest, ToolImage, TurnHandlers } from "../src/agents/types.js";

function recorder(decision: "allow" | "allow_for_task" | "deny" = "allow") {
  const log = { text: "", activity: [] as string[], approvals: [] as ApprovalRequest[], images: [] as ToolImage[] };
  const handlers: TurnHandlers = {
    onText: (delta) => void (log.text += delta),
    onImage: (image) => void log.images.push(image),
    onActivity: (line) => void log.activity.push(line),
    approve: async (request) => {
      log.approvals.push(request);
      return decision;
    },
    ask: async (questions) => Object.fromEntries(questions.map((question) => [question.id, [question.options[0]?.label ?? "?"]])),
  };
  return { log, handlers };
}

// Only the fields the runner reads; the SDK's real messages carry more.
const fake = (message: unknown) => message as SDKMessage;

test("ClaudeRunner streams text, asks for approval, and returns the session", async () => {
  let seen: Options | undefined;
  const runner = new ClaudeRunner(undefined, ({ options }) => {
    seen = options;
    return (async function* () {
      yield fake({ type: "system", subtype: "init", session_id: "s1" });
      yield fake({ type: "stream_event", parent_tool_use_id: null, session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } });
      yield fake({ type: "assistant", parent_tool_use_id: null, session_id: "s1", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } });
      yield fake({ type: "assistant", parent_tool_use_id: null, session_id: "s1", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/tmp/a.ts" } }] } });
      const permission = await options!.canUseTool!("Bash", { command: "npm test" }, { signal: new AbortController().signal, suggestions: [] } as never);
      assert.equal(permission?.behavior, "deny");
      const answered = await options!.canUseTool!(
        "AskUserQuestion",
        { questions: [{ question: "Which?", header: "Pick", options: [{ label: "A", description: "" }], multiSelect: false }] },
        { signal: new AbortController().signal } as never,
      );
      assert.deepEqual(answered?.behavior === "allow" ? answered.updatedInput?.answers : undefined, { "Which?": "A" });
      yield fake({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1" });
    })();
  });
  const { log, handlers } = recorder("deny");
  const result = await runner.runTurn({ sessionId: "s0", cwd: "/tmp", prompt: "go", effort: "low", handlers, signal: new AbortController().signal });
  assert.deepEqual(result, { status: "completed", sessionId: "s1" });
  assert.equal(seen?.resume, "s0");
  assert.equal(seen?.effort, "low");
  assert.equal(log.text, "Hi");
  assert.deepEqual(log.activity, ["Running `npm test`", "Read `tmp/a.ts`"]);
  assert.equal(log.approvals[0]?.detail, "npm test");
});

test("ClaudeRunner reports errors as a failed turn", async () => {
  const runner = new ClaudeRunner(undefined, () =>
    (async function* () {
      yield fake({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"], session_id: "s1" });
    })(),
  );
  const { handlers } = recorder();
  const result = await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", handlers, signal: new AbortController().signal });
  assert.deepEqual(result, { status: "failed", sessionId: "s1", error: "boom" });
});

test("ClaudeRunner takes messages while it works, and a turn ends only once they're read", async () => {
  const read: string[] = [];
  let steer: ((text: string) => Promise<boolean>) | undefined;
  const runner = new ClaudeRunner(undefined, ({ prompt }) =>
    (async function* () {
      const input = prompt[Symbol.asyncIterator]();
      /** As Claude Code does: repeats each message once it has read it. */
      const next = async () => {
        const message = (await input.next()).value!;
        read.push(message.message.content as string);
        return fake({ ...message, isReplay: true, session_id: "s1" });
      };
      const says = (text: string) => fake({ type: "stream_event", parent_tool_use_id: null, session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
      const done = fake({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s1" });
      yield await next();
      assert.equal(await steer!("no music"), true);
      yield await next();
      yield says("Cut it.");
      // Sent as it finishes, so this end isn't the last.
      assert.equal(await steer!("one more"), true);
      yield done;
      yield await next();
      yield says("And that.");
      yield done;
      assert.fail("the turn is over");
    })(),
  );
  const { log, handlers } = recorder();
  const result = await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", handlers: { ...handlers, steerable: (send) => void (steer = send) }, signal: new AbortController().signal });
  assert.equal(result.status, "completed");
  assert.deepEqual(read, ["go", "no music", "one more"]);
  assert.equal(log.text, "Cut it.\n\nAnd that.");
  assert.equal(await steer!("too late"), false, "it queues for the next turn instead");
});

/** Claude Code with something in the background: starts it, says so, then answers AgentDock's question with each of `answers`. */
function background(answers: string[], after?: { says: string }, quietMs = 20) {
  const asked: string[] = [];
  const runner = new ClaudeRunner(
    undefined,
    ({ prompt, options }) =>
      (async function* () {
        const input = prompt[Symbol.asyncIterator]();
        const says = (text: string) => fake({ type: "stream_event", parent_tool_use_id: null, session_id: "s1", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
        const done = fake({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s1" });
        const tasks = (...descriptions: string[]) => fake({ type: "system", subtype: "background_tasks_changed", session_id: "s1", tasks: [...descriptions.map((description) => ({ description })), { description: "a watcher", ambient: true }] });
        await input.next();
        yield tasks("Run the checks");
        yield says("Waiting for the checks.");
        yield done;
        for (const answer of answers) {
          const { value } = await input.next();
          asked.push(value!.message.content as string);
          yield fake({ ...value!, isReplay: true, session_id: "s1" });
          yield says(answer);
          yield done;
        }
        yield tasks();
        if (after) {
          yield says(after.says);
          yield done;
        }
        await new Promise((_, reject) => options!.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
      })(),
    quietMs,
  );
  const { log, handlers } = recorder();
  return { asked, log, run: (signal = new AbortController().signal) => runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", handlers, signal }) };
}

test("ClaudeRunner keeps the turn open for background work the agent waits for", async () => {
  const waits = background(["WAIT."], { says: " They pass." });
  assert.equal((await waits.run()).status, "completed");
  assert.match(waits.asked[0]!, /Run the checks/);
  assert.doesNotMatch(waits.asked[0]!, /a watcher/, "not work");
  assert.equal(waits.log.text, "Waiting for the checks. They pass.", "the question and its answer stay out of the thread");
  assert.deepEqual(waits.log.activity, ["Waiting for Run the checks"]);

  const silent = background(["WAIT"]);
  assert.equal((await silent.run()).status, "completed", "nothing came once it was over");
});

test("ClaudeRunner ends a turn whose background work nobody waits for, and keeps what it says instead of an answer", async () => {
  const server = background(["Done"]);
  assert.equal((await server.run()).status, "completed");
  assert.equal(server.log.text, "Waiting for the checks.");

  const chatty = background(["It's a dev server.", "Still a dev server."]);
  assert.equal((await chatty.run()).status, "completed", "asked twice at most");
  assert.equal(chatty.log.text, "Waiting for the checks.\n\nIt's a dev server.\n\nStill a dev server.");
});

test("stopping a turn that waits for background work stops it", async () => {
  const stop = new AbortController();
  const waits = background(["WAIT"], undefined, 60_000);
  setTimeout(() => stop.abort(), 20);
  assert.equal((await waits.run(stop.signal)).status, "interrupted");
});

test("CodexRunner runs a turn over the app-server protocol", async () => {
  const script = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
  const runner = new CodexRunner(new CodexAppServer(process.execPath, [script]), undefined);
  try {
    const { log, handlers } = recorder("allow_for_task");
    // The saved thread is gone, so the runner starts a new one.
    const result = await runner.runTurn({ sessionId: "old", cwd: "/tmp", prompt: "go", handlers, signal: new AbortController().signal });
    assert.deepEqual(result, { status: "completed", sessionId: "t1" });
    assert.equal(log.text, "resumes=1 decision=acceptForSession");
    // The thread is open now, so the next turn goes straight in.
    const again = recorder("allow");
    await runner.runTurn({ sessionId: "t1", cwd: "/tmp", prompt: "more", handlers: again.handlers, signal: new AbortController().signal });
    assert.match(again.log.text, /^resumes=1 /, "no second resume");
    assert.deepEqual(log.activity, ["Running `ls`"]);
    assert.deepEqual(log.approvals, [{ title: "Run a command", kind: "command", detail: "ls", reason: "look" }]);
    assert.deepEqual(log.images.map((image) => image.data.toString()), ["screen"], "the browser's screenshot; the other tool's picture stays out");
  } finally {
    await runner.close();
  }
});

test("CodexRunner says when a picture in the thread's history breaks it, and not for other failures", async () => {
  const script = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
  const runner = new CodexRunner(new CodexAppServer(process.execPath, [script]), undefined);
  try {
    for (const [error, broken] of [
      ['{"type":"error","error":{"message":"input_image image_url must be valid base64","type":"invalid_request_error"},"status":400}', true],
      ["You've hit your usage limit.", undefined],
    ] as const) {
      const result = await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: `fail: ${error}`, handlers: recorder().handlers, signal: new AbortController().signal });
      assert.equal(result.status, "failed");
      assert.equal(result.error, error);
      assert.equal(result.broken, broken);
    }
  } finally {
    await runner.close();
  }
});

test("CodexRunner explains when Codex can't start", async () => {
  const runner = new CodexRunner(new CodexAppServer("/nonexistent/codex"), undefined);
  const { handlers } = recorder();
  const result = await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", handlers, signal: new AbortController().signal });
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /CODEX_PATH/);
});

test("ClaudeRunner keeps 'approve for this task' in memory and applies it on the next turn", async () => {
  const seen: Options[] = [];
  const runner = new ClaudeRunner(undefined, ({ options }) => {
    seen.push(options!);
    return (async function* () {
      yield fake({ type: "system", subtype: "init", session_id: "s1" });
      if (seen.length === 1) {
        const suggestions = [{ type: "addRules", behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }] }];
        const permission = await options!.canUseTool!("Bash", { command: "npm test" }, { signal: new AbortController().signal, suggestions } as never);
        assert.deepEqual(permission?.behavior === "allow" ? permission.updatedPermissions?.map((update) => update.destination) : undefined, ["session"]);
      }
      yield fake({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s1" });
    })();
  });
  const { handlers } = recorder("allow_for_task");
  const signal = new AbortController().signal;
  await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "one", handlers, signal });
  await runner.runTurn({ sessionId: "s1", cwd: "/tmp", prompt: "two", handlers, signal });
  assert.equal(seen[0]?.allowedTools, undefined);
  assert.deepEqual(seen[1]?.allowedTools, ["Bash(npm test:*)"]);
});

test("the default model is the one the agent's own settings pick", async () => {
  const listed = [
    { value: "default", displayName: "Default (recommended)", resolvedModel: "claude-opus-5-6" },
    { value: "opus", displayName: "Opus 5.6", resolvedModel: "claude-opus-5-6" },
    { value: "sonnet", displayName: "Sonnet 5.6", resolvedModel: "claude-sonnet-5-6" },
  ];
  const usual = async (getSettings?: () => Promise<unknown>) => {
    const query = () => ({ supportedModels: async () => listed, getSettings, close: () => {} });
    const models = await new ClaudeRunner(undefined, { load: async () => ({ query }) as never, executable: () => "claude" }).models();
    assert.ok(!models.some((model) => model.value === "default"), "it's one of the others under another name");
    return models.filter((model) => model.isDefault).map((model) => model.label);
  };
  assert.deepEqual(await usual(async () => ({ applied: { model: "claude-sonnet-5-6" } })), ["Sonnet 5.6"]);
  assert.deepEqual(await usual(async () => ({ applied: { model: "claude-next" } })), ["claude-next"], "one it doesn't list");
  assert.deepEqual(await usual(), ["Opus 5.6"], "a Claude Code that can't say");

  const script = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
  for (const [configured, expected] of [["gpt-5", "gpt-5"], ["error", "GPT-6"]]) {
    process.env.FAKE_CODEX_MODEL = configured;
    const codex = new CodexRunner(new CodexAppServer(process.execPath, [script]), undefined);
    try {
      assert.deepEqual((await codex.models()).filter((model) => model.isDefault).map((model) => model.label), [expected]);
    } finally {
      delete process.env.FAKE_CODEX_MODEL;
      await codex.close();
    }
  }
});

test("CodexRunner lists visible models, reads usage, and passes a turn's model", async () => {
  const script = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
  const runner = new CodexRunner(new CodexAppServer(process.execPath, [script]), undefined);
  try {
    assert.deepEqual(await runner.models(), [{ value: "gpt-6", label: "GPT-6", isDefault: true }]);
    assert.deepEqual(await runner.usage(), {
      plan: "plus",
      windows: [
        { label: "5-hour", usedPercent: 42.5, resetsAt: 1_900_000_000_000 },
        { label: "Weekly", usedPercent: 10 },
      ],
    });
    const { log, handlers } = recorder("allow");
    await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", model: "gpt-6", handlers, signal: new AbortController().signal });
    assert.match(log.text, /model=gpt-6 /);
  } finally {
    await runner.close();
  }
});

test("a machine's ceiling shapes how each CLI is started", async () => {
  // Claude: the tools above the ceiling aren't offered at all.
  const seen: Options[] = [];
  const claude = new ClaudeRunner(undefined, ({ options }) => {
    seen.push(options!);
    return (async function* () {
      yield fake({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s" });
    })();
  });
  const { handlers } = recorder();
  const signal = new AbortController().signal;
  for (const ceiling of ["read", "edits", "full"] as const) await claude.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", ceiling, handlers, signal });
  assert.deepEqual(seen[0]?.disallowedTools, ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
  assert.deepEqual(seen[1]?.disallowedTools, ["Bash"]);
  assert.equal(seen[2]?.disallowedTools, undefined);

  // Codex: the sandbox itself is read-only, since sandboxed commands never ask.
  const script = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
  for (const [ceiling, expected] of [
    ["read", /sandbox=read-only policy=on-request/],
    ["edits", /sandbox=workspace-write policy=untrusted/],
  ] as const) {
    const codex = new CodexRunner(new CodexAppServer(process.execPath, [script]), undefined);
    const run = recorder("allow");
    await codex.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", ceiling, handlers: run.handlers, signal });
    assert.match(run.log.text, expected);
    await codex.close();
  }
});

test("Claude Code's not-signed-in errors become an instruction for the machine's owner", async () => {
  const { explainError } = await import("../src/agents/claude.js");
  for (const error of [
    "Not logged in · Please run /login",
    "Invalid API key · Please run /login",
    "OAuth token has expired",
    "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again",
  ])
    assert.match(explainError(error), /run `claude` in a terminal and type \/login there/, error);
  assert.equal(explainError("Something else broke"), "Something else broke");
});

test("ClaudeRunner passes on a browser's screenshots, not other tools' images", async () => {
  const picture = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  const runner = new ClaudeRunner(undefined, () =>
    (async function* () {
      yield fake({
        type: "assistant",
        parent_tool_use_id: null,
        session_id: "s1",
        message: { content: [{ type: "tool_use", id: "u1", name: "mcp__playwright__browser_take_screenshot", input: {} }, { type: "tool_use", id: "u2", name: "Read", input: { file_path: "logo.png" } }] },
      });
      yield fake({
        type: "user",
        parent_tool_use_id: null,
        session_id: "s1",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "u1", content: [picture("c2NyZWVu")] }, { type: "tool_result", tool_use_id: "u2", content: [picture("bG9nbw==")] }] },
      });
      yield fake({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "s1" });
    })(),
  );
  const { log, handlers } = recorder();
  await runner.runTurn({ sessionId: null, cwd: "/tmp", prompt: "go", handlers, signal: new AbortController().signal });
  assert.deepEqual(log.images.map((image) => image.data.toString()), ["screen"]);
});
