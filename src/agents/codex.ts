import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { isBrowserTool, mcpImages } from "./images.js";
import {
  clip,
  fromFolder,
  type AgentRunner,
  type ApprovalDecision,
  type ModelOption,
  type Question,
  type TurnOptions,
  type TurnResult,
  type Usage,
  withDefault,
} from "./types.js";

type Json = Record<string, unknown>;

interface ThreadListener {
  notification(method: string, params: Json): void;
  request(method: string, params: Json): Promise<unknown>;
}

class RpcError extends Error {}

/**
 * A picture in the thread's history that OpenAI refuses ("input_image image_url must be valid
 * base64"). Turns start with text alone, so it's one Codex sends again each time.
 */
const BAD_PICTURE = /input_image|image_url|image data/i;

/**
 * Speaks the Codex app-server protocol (JSON lines over stdio) to the user's own Codex CLI,
 * which keeps its own login. One process serves every Codex task; events are routed by thread.
 */
export class CodexAppServer {
  private child: ChildProcessWithoutNullStreams | undefined;
  private ready: Promise<void> | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly threads = new Map<string, ThreadListener>();
  /** Bumped each time Codex starts, so callers know which threads it still has open. */
  generation = 0;

  constructor(
    private readonly command: string,
    private readonly args: string[] = ["app-server"],
  ) {}

  async start(): Promise<void> {
    this.ready ??= this.launch();
    return this.ready;
  }

  private async launch(): Promise<void> {
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    this.generation++;
    child.stderr.resume();
    // Writing to a Codex that just died fails before "exit" fires; "exit" reports it.
    child.stdin.on("error", () => {});
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = undefined;
      for (const { reject } of this.pending.values()) reject(new Error("Codex stopped unexpectedly."));
      this.pending.clear();
      for (const listener of this.threads.values()) listener.notification("codex/exited", {});
    });
    const spawned = new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) =>
        reject(new Error(`Could not start Codex (${this.command}): ${error.message}. Set CODEX_PATH in .env.`)),
      );
    });
    createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
    await spawned;
    await this.request("initialize", {
      clientInfo: { name: "agent-discord", title: "Agent Discord", version: "1.0.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.send({ method: "initialized" });
  }

  request<T = Json>(method: string, params: Json): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ id, method, params });
    });
  }

  /** Routes a thread's notifications and server requests to `listener` until unsubscribed. */
  subscribe(threadId: string, listener: ThreadListener): () => void {
    this.threads.set(threadId, listener);
    return () => {
      if (this.threads.get(threadId) === listener) this.threads.delete(threadId);
    };
  }

  async close(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    child?.kill();
  }

  private send(message: Json) {
    this.child?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string) {
    let message: Json;
    try {
      message = JSON.parse(line) as Json;
    } catch {
      return;
    }
    const { id, method } = message;
    const params = (message.params ?? {}) as Json;
    if (typeof method !== "string") {
      const waiting = typeof id === "number" ? this.pending.get(id) : undefined;
      if (!waiting) return;
      this.pending.delete(id as number);
      const error = message.error as { message?: string } | undefined;
      if (error) waiting.reject(new RpcError(error.message ?? "Codex rejected the request."));
      else waiting.resolve(message.result);
      return;
    }
    const listener = typeof params.threadId === "string" ? this.threads.get(params.threadId) : undefined;
    if (id === undefined) {
      listener?.notification(method, params);
      return;
    }
    // A request from Codex (an approval or a question) expects an answer with the same id.
    const answer = listener ? listener.request(method, params) : Promise.reject(new RpcError("No task owns this thread."));
    answer.then(
      (result) => this.send({ id, result }),
      (error: unknown) =>
        this.send({ id, error: { code: -32000, message: error instanceof Error ? error.message : "Declined." } }),
    );
  }
}

const DECISIONS: Record<ApprovalDecision, string> = {
  allow: "accept",
  allow_for_task: "acceptForSession",
  deny: "decline",
};

interface CodexQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[] | null;
}

export class CodexRunner implements AgentRunner {
  /** Threads already open in the running Codex, by the generation that opened them. */
  private readonly open = new Map<string, number>();
  /** The model each thread was opened with, for when a turn doesn't name one. */
  private readonly threadModels = new Map<string, string>();

  constructor(
    private readonly server: CodexAppServer,
    private readonly model: string | undefined,
  ) {}

  async close() {
    await this.server.close();
  }

  async models(): Promise<ModelOption[]> {
    await this.server.start();
    const [{ data }, configured] = await Promise.all([
      this.server.request<{ data: { model: string; displayName: string; hidden: boolean; isDefault: boolean }[] }>("model/list", {}),
      // The list's own default is Codex's, which the owner's config.toml can change.
      this.server.request<{ config?: { model?: string | null } }>("config/read", {}).then(
        ({ config }) => config?.model,
        () => undefined,
      ),
    ]);
    const models = data.filter((model) => !model.hidden).map((model) => ({ value: model.model, label: model.displayName }));
    return withDefault(models, configured ?? data.find((model) => model.isDefault)?.model);
  }

  async usage(): Promise<Usage | undefined> {
    await this.server.start();
    type Window = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null;
    const { rateLimits } = await this.server.request<{ rateLimits: { primary: Window; secondary: Window; planType: string | null } }>(
      "account/rateLimits/read",
      {},
    );
    const windows: Usage["windows"] = [];
    for (const [fallback, window] of [
      ["Short-term", rateLimits.primary],
      ["Weekly", rateLimits.secondary],
    ] as const) {
      if (!window) continue;
      windows.push({
        label: window.windowDurationMins ? windowName(window.windowDurationMins) : fallback,
        usedPercent: window.usedPercent,
        ...(window.resetsAt ? { resetsAt: window.resetsAt * 1000 } : {}),
      });
    }
    return { ...(rateLimits.planType ? { plan: rateLimits.planType } : {}), windows };
  }

  async runTurn({ sessionId, cwd, prompt, handlers, signal, model, effort, ceiling = "full" }: TurnOptions): Promise<TurnResult> {
    try {
      await this.server.start();
    } catch (cause) {
      return { status: "failed", sessionId, error: cause instanceof Error ? cause.message : String(cause) };
    }
    const threadSettings = {
      cwd,
      // Codex runs sandboxed commands without asking, so the ceiling shapes the sandbox itself:
      // read-only can't write at all, and "untrusted" asks before anything but harmless reads.
      approvalPolicy: ceiling === "edits" ? "untrusted" : "on-request",
      sandbox: ceiling === "read" ? "read-only" : "workspace-write",
      ...(this.model ? { model: this.model } : {}),
    };
    let threadId = sessionId;
    // Re-opening a thread Codex already has open only costs time.
    if (threadId && this.open.get(threadId) !== this.server.generation) {
      try {
        const resumed = await this.server.request<{ model?: string }>("thread/resume", { threadId, ...threadSettings });
        if (resumed.model) this.threadModels.set(threadId, resumed.model);
      } catch {
        // The saved thread is gone; carry on in a new one rather than failing the task.
        threadId = null;
      }
    }
    if (!threadId) {
      const started = await this.server.request<{ thread: { id: string }; model?: string }>("thread/start", threadSettings);
      if (started.model) this.threadModels.set(started.thread.id, started.model);
      threadId = started.thread.id;
    }
    const thread = threadId;
    const using = model ?? this.threadModels.get(thread);
    if (using) handlers.onModel?.(using);
    this.open.set(thread, this.server.generation);

    return new Promise<TurnResult>((resolve) => {
      let turnId: string | undefined;
      let wroteText = false;
      let needsBreak = false;
      const fileChanges = new Map<string, string[]>();
      const turnAbort = new AbortController();

      const finish = (result: TurnResult) => {
        unsubscribe();
        signal.removeEventListener("abort", interrupt);
        turnAbort.abort();
        resolve(result);
      };
      const interrupt = () => {
        if (turnId) this.server.request("turn/interrupt", { threadId: thread, turnId }).catch(() => {});
      };

      const unsubscribe = this.server.subscribe(thread, {
        notification: (method, params) => {
          if (method === "codex/exited") {
            finish({ status: "failed", sessionId: thread, error: "Codex stopped unexpectedly." });
          } else if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
            if (needsBreak) handlers.onText("\n\n");
            needsBreak = false;
            wroteText = true;
            handlers.onText(params.delta);
          } else if (method === "item/completed") {
            const item = (params.item ?? {}) as Json;
            if (item.type === "agentMessage" && wroteText) needsBreak = true;
            else if (item.type === "mcpToolCall" && handlers.onImage && isBrowserTool(`${String(item.server)}.${String(item.tool)}`))
              for (const image of mcpImages(item.result)) handlers.onImage(image);
          } else if (method === "item/started") {
            const item = (params.item ?? {}) as Json;
            if (item.type === "commandExecution" && typeof item.command === "string")
              handlers.onActivity(`Running \`${clip(fromFolder(item.command, cwd), 80)}\``);
            else if (item.type === "fileChange" && Array.isArray(item.changes)) {
              const paths = (item.changes as { path: string }[]).map((change) => change.path);
              fileChanges.set(String(item.id), paths);
              handlers.onActivity(`Editing ${paths.map((path) => `\`${clip(fromFolder(path, cwd), 60)}\``).join(", ")}`);
            } else if (item.type === "mcpToolCall") handlers.onActivity(`Using ${String(item.server)}.${String(item.tool)}`);
            else if (item.type === "webSearch") handlers.onActivity("Searching the web");
          } else if (method === "turn/completed") {
            const turn = (params.turn ?? {}) as { id?: string; status?: string; error?: { message?: string } | null };
            if (turnId && turn.id && turn.id !== turnId) return;
            const status = turn.status === "completed" ? "completed" : turn.status === "interrupted" ? "interrupted" : "failed";
            const error = turn.error?.message ?? "Codex could not finish this turn.";
            finish({
              status,
              sessionId: thread,
              ...(status === "failed" ? { error, ...(BAD_PICTURE.test(error) ? { broken: true } : {}) } : {}),
            });
          }
        },
        request: async (method, params) => {
          if (method === "item/commandExecution/requestApproval") {
            const decision = await handlers.approve(
              {
                title: "Run a command",
                kind: "command",
                detail: typeof params.command === "string" ? params.command : "(command not shown)",
                ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
              },
              turnAbort.signal,
            );
            return { decision: DECISIONS[decision] };
          }
          if (method === "item/fileChange/requestApproval") {
            const paths = fileChanges.get(String(params.itemId)) ?? [];
            const decision = await handlers.approve(
              {
                title: "Change files",
                kind: "edit",
                detail: paths.length ? paths.join("\n") : "Apply the proposed edits",
                ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
              },
              turnAbort.signal,
            );
            return { decision: DECISIONS[decision] };
          }
          if (method === "item/tool/requestUserInput") {
            const asked = (params.questions ?? []) as CodexQuestion[];
            const questions: Question[] = asked.map((question) => ({
              id: question.id,
              header: question.header,
              question: question.question,
              options: question.options ?? [],
              multiSelect: false,
            }));
            const answers = await handlers.ask(questions, turnAbort.signal);
            return {
              answers: Object.fromEntries(questions.map((question) => [question.id, { answers: answers[question.id] ?? [] }])),
            };
          }
          // Anything else (extra permissions, MCP sign-in prompts) is declined rather than guessed at.
          throw new RpcError(`Agent Discord does not handle ${method}.`);
        },
      });

      signal.addEventListener("abort", interrupt, { once: true });
      this.server
        .request<{ turn: { id: string } }>("turn/start", {
          threadId: thread,
          input: [{ type: "text", text: prompt, text_elements: [] }],
          ...(model ? { model } : {}),
          // shortcut: Codex keeps a turn's effort for the thread's later turns, so going back to
          // Default leaves a thread at the last level picked; send its config's level if that matters.
          ...(effort ? { effort } : {}),
        })
        .then(({ turn }) => {
          turnId = turn.id;
          if (signal.aborted) interrupt();
          handlers.steerable?.((text) =>
            turnAbort.signal.aborted || signal.aborted
              ? Promise.resolve(false)
              : this.server.request("turn/steer", { threadId: thread, expectedTurnId: turn.id, input: [{ type: "text", text, text_elements: [] }] }).then(
                  () => true,
                  () => false,
                ),
          );
        })
        .catch((cause: unknown) =>
          finish({ status: "failed", sessionId: thread, error: cause instanceof Error ? cause.message : String(cause) }),
        );
    });
  }
}

function windowName(minutes: number): string {
  if (minutes % (60 * 24 * 7) === 0) return minutes === 60 * 24 * 7 ? "Weekly" : `${minutes / (60 * 24 * 7)}-week`;
  if (minutes % (60 * 24) === 0) return `${minutes / (60 * 24)}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}
