import { randomUUID } from "node:crypto";
import type { CanUseTool, Options, PermissionMode, PermissionResult, PermissionUpdate, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeSignIn, type ClaudeSdk } from "./claudeSdk.js";
import { isBrowserTool } from "./images.js";
import { clip, fromFolder, type AgentRunner, type ModelOption, type Question, type TurnOptions, type TurnResult, type Usage, withDefault } from "./types.js";

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => AsyncIterable<SDKMessage>;

/** What Claude Code reads during a turn: the prompt, then whatever is added while it works. */
function messageStream() {
  const waiting: SDKUserMessage[] = [];
  let wake = () => {};
  let ended = false;
  return {
    /** Returns the message's ID, which Claude Code repeats once it has read it. */
    send(text: string): string {
      const uuid = randomUUID();
      waiting.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid, priority: "next" });
      wake();
      return uuid;
    },
    end() {
      ended = true;
      wake();
    },
    messages: (async function* () {
      while (true) {
        while (waiting.length) yield waiting.shift()!;
        if (ended) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    })(),
  };
}

/**
 * Asked when a turn would end with something still running in the background. It stops with the
 * turn, so a check the agent meant to hear back from would be lost with its work; a dev server
 * needn't hold the turn open. Only the agent knows which it is.
 */
const stillRunning = (tasks: string[]) =>
  `(AgentDock: your turn is about to end, and that stops what you left running in the background: ${clip(tasks.join("; "), 300)}. Is your work waiting for it? Answer with one word and no tools: WAIT to keep the turn open until it finishes, or DONE to end now.)`;

/** The SDK, loaded when first needed, and the user's own `claude` for it to drive, looked up each time since it can move. */
export interface ClaudeInstall {
  load: () => Promise<Pick<ClaudeSdk, "query">>;
  executable: () => string;
}

/** The model Claude Code works with as its owner set it up. The SDK has this call but no type for it, so it may be missing. */
async function modelInUse(query: Query): Promise<string | undefined> {
  try {
    return (await (query as Query & { getSettings(): Promise<{ applied?: { model?: string } }> }).getSettings()).applied?.model;
  } catch {
    return undefined;
  }
}

/**
 * Runs Claude Code through the Claude Agent SDK, which drives the user's own Claude Code
 * installation and its local login. Tool permissions come back through `approve`.
 */
export class ClaudeRunner implements AgentRunner {
  /** "Approve for this task" grants, per session. Kept in memory so nothing is written to the workspace's settings. */
  private readonly grants = new Map<string, { tools: Set<string>; mode?: PermissionMode }>();

  constructor(
    private readonly model: string | undefined,
    /** Tests pass a stand-in for the SDK's `query`. */
    private readonly source: ClaudeInstall | QueryFn,
    /** How long a turn that waited stays open once its background work is over, for Claude Code to go on with it. */
    private readonly quietMs = 30_000,
  ) {}

  private query(params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }): AsyncIterable<SDKMessage> {
    const source = this.source;
    if (typeof source === "function") return source(params);
    return (async function* () {
      const sdk = await source.load();
      yield* sdk.query({ ...params, options: { ...params.options, pathToClaudeCodeExecutable: source.executable() } });
    })();
  }

  /** Starts Claude Code without sending it anything, to ask it about models and usage. */
  private async withIdleClaude<T>(ask: (query: Query) => Promise<T>): Promise<T> {
    if (typeof this.source === "function") throw new Error("Claude Code isn't available here.");
    const sdk = await this.source.load();
    const idle = (async function* (): AsyncGenerator<never> {
      await new Promise(() => {});
    })();
    const query = sdk.query({ prompt: idle as AsyncIterable<never>, options: { permissionMode: "default", pathToClaudeCodeExecutable: this.source.executable() } });
    try {
      return await ask(query);
    } finally {
      query.close();
    }
  }

  /** Whether Claude Code on this machine has a login to work with. */
  async signedIn(): Promise<boolean> {
    const account = await this.withIdleClaude((query) => query.accountInfo());
    // Other providers (Bedrock, Vertex, gateways) authenticate outside Claude Code.
    if (account.apiProvider && account.apiProvider !== "firstParty") return true;
    return Boolean(account.email || account.apiKeySource || account.tokenSource || account.subscriptionType);
  }

  async models(): Promise<ModelOption[]> {
    const [listed, using] = await this.withIdleClaude((query) => Promise.all([query.supportedModels(), modelInUse(query)]));
    // Its "default" entry is a model listed again, and not always the one its settings pick.
    const id = using ?? listed.find((model) => model.value === "default")?.resolvedModel;
    const models = listed.filter((model) => model.value !== "default");
    const match = models.find((model) => model.resolvedModel === id) ?? models.find((model) => model.value === id);
    return withDefault(models.map((model) => ({ value: model.value, label: model.displayName })), match?.value ?? id);
  }

  async usage(): Promise<Usage | undefined> {
    // The SDK marks this call experimental; if it changes, usage just shows as unavailable.
    const report = await this.withIdleClaude((query) => query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }));
    if (!report.rate_limits_available || !report.rate_limits) return undefined;
    const limits = report.rate_limits;
    const windows: Usage["windows"] = [];
    const add = (label: string, window: { utilization: number | null; resets_at: string | null } | null | undefined) => {
      if (window?.utilization == null) return;
      windows.push({ label, usedPercent: window.utilization, ...(window.resets_at ? { resetsAt: Date.parse(window.resets_at) } : {}) });
    };
    add("5-hour", limits.five_hour);
    add("Weekly", limits.seven_day);
    add("Weekly (Opus)", limits.seven_day_opus);
    add("Weekly (Sonnet)", limits.seven_day_sonnet);
    for (const scoped of limits.model_scoped ?? []) add(`Weekly (${scoped.display_name})`, scoped);
    return { ...(report.subscription_type ? { plan: report.subscription_type } : {}), windows };
  }

  async runTurn({ sessionId, cwd, prompt, handlers, signal, model, effort, ceiling = "full" }: TurnOptions): Promise<TurnResult> {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener("abort", abort, { once: true });
    let session = sessionId;
    /** Tool names by call, to tell a browser's screenshot from other images in results. */
    const toolNames = new Map<string, string>();
    const input = messageStream();
    const first = input.send(prompt);
    /** What was added since, until Claude Code has read it. */
    const unread = new Set<string>();
    let over = false;
    /** What runs in the background, as Claude Code last listed it. */
    let running: string[] = [];
    /** The latest `stillRunning`, and what was said since it was read; its answer isn't for the thread. */
    let question: string | undefined;
    let answer: string | undefined;
    /** Questions answered with something else. */
    let unanswered = 0;
    /** It said WAIT and hasn't gone on yet. If nothing comes after its background work ends, the turn is over. */
    let waiting = false;
    let quiet: NodeJS.Timeout | undefined;
    let ended = false;
    const waitedOut = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        ended = true;
        abortController.abort();
      }, this.quietMs);
    };
    const passOn = () => {
      if (answer) handlers.onText(`\n\n${answer}`);
      answer = undefined;
    };

    const canUseTool: CanUseTool = async (toolName, input, { signal: toolSignal, suggestions, decisionReason }) => {
      if (toolName === "AskUserQuestion") return answerQuestions(input, (questions) => handlers.ask(questions, toolSignal));
      const decision = await handlers.approve(
        {
          title: toolTitle(toolName),
          kind: toolName === "Bash" ? "command" : ["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(toolName) ? "edit" : "other",
          detail: toolDetail(toolName, input),
          ...(decisionReason ? { reason: decisionReason } : {}),
        },
        toolSignal,
      );
      if (decision === "deny") return { behavior: "deny", message: "The user declined this action." };
      if (decision !== "allow_for_task" || !suggestions?.length) return { behavior: "allow", updatedInput: input };
      const forSession = suggestions.map((update) => ({ ...update, destination: "session" as const }));
      if (session) this.remember(session, forSession);
      return { behavior: "allow", updatedInput: input, updatedPermissions: forSession };
    };

    try {
      const messages = this.query({
        prompt: input.messages,
        options: {
          cwd,
          abortController,
          canUseTool,
          includePartialMessages: true,
          extraArgs: { "replay-user-messages": null },
          // Below the ceiling these tools don't exist for Claude, even where its own settings allow them.
          ...(ceiling === "full" ? {} : { disallowedTools: ceiling === "read" ? ["Bash", ...EDIT_TOOLS] : ["Bash"] }),
          ...(session ? { resume: session } : {}),
          ...this.granted(session),
          ...((model ?? this.model) ? { model: model ?? this.model } : {}),
          ...(effort ? { effort } : {}),
        },
      });
      for await (const message of messages) {
        if ("session_id" in message && typeof message.session_id === "string") session = message.session_id;
        if (message.type === "system" && message.subtype === "init") {
          handlers.onModel?.(message.model);
          // It goes on, so it isn't quiet, however long its first words take.
          waiting = false;
          clearTimeout(quiet);
        }
        if (message.type === "user" && "isReplay" in message) {
          // Offered only once this Claude Code has shown it repeats what it reads: without that, a turn couldn't tell when to end.
          if (message.uuid === first)
            handlers.steerable?.(async (text) => {
              if (over) return false;
              unread.add(input.send(text));
              return true;
            });
          else if (message.uuid) unread.delete(message.uuid);
          if (message.uuid && message.uuid === question) answer = "";
        } else if (message.type === "system" && message.subtype === "background_tasks_changed") {
          running = message.tasks.filter((task) => !task.ambient).map((task) => task.description);
          if (waiting && !running.length) waitedOut();
        } else if (message.type === "stream_event" && message.parent_tool_use_id === null) {
          waiting = false;
          clearTimeout(quiet);
          const event = message.event;
          if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") continue;
          if (answer === undefined) handlers.onText(event.delta.text);
          else answer += event.delta.text;
        } else if (message.type === "assistant" && message.parent_tool_use_id === null) {
          if (message.message.content.some((block) => block.type === "tool_use")) passOn();
          for (const block of message.message.content) {
            if (block.type === "tool_use") toolNames.set(block.id, block.name);
            if (block.type === "tool_use" && block.name !== "AskUserQuestion")
              handlers.onActivity(activity(block.name, block.input as Record<string, unknown>, cwd));
          }
        } else if (message.type === "user" && message.parent_tool_use_id === null && handlers.onImage) {
          const content = message.message.content;
          for (const block of Array.isArray(content) ? content : []) {
            if (block.type !== "tool_result" || !Array.isArray(block.content) || !isBrowserTool(toolNames.get(block.tool_use_id) ?? "")) continue;
            for (const part of block.content)
              if (part.type === "image" && part.source.type === "base64") handlers.onImage({ data: Buffer.from(part.source.data, "base64"), mediaType: part.source.media_type });
          }
        } else if (message.type === "result") {
          if (signal.aborted) return { status: "interrupted", sessionId: session };
          if (message.subtype === "success" && !message.is_error) {
            const said = /^\W*(wait|done)\W*$/i.exec(answer ?? "")?.[1]?.toLowerCase();
            if (said) answer = undefined;
            else if (answer !== undefined) {
              unanswered++;
              passOn();
            }
            if (unread.size) {
              // Something was added just as it finished: Claude Code goes on with that, and ends again.
              handlers.onText("\n\n");
              continue;
            }
            if (said === "wait") {
              waiting = true;
              handlers.onActivity(`Waiting for ${clip(running.join("; "), 150) || "background work"}`);
              if (!running.length) waitedOut();
              continue;
            }
            if (said === "done" || !running.length || unanswered > 1) return { status: "completed", sessionId: session };
            question = input.send(stillRunning(running));
            unread.add(question);
            continue;
          }
          const error = message.subtype === "success" ? message.result : message.errors.join("\n");
          return { status: "failed", sessionId: session, error: explainError(error || message.subtype, typeof this.source === "function" ? undefined : this.source.executable()) };
        }
      }
      if (signal.aborted) return { status: "interrupted", sessionId: session };
      if (ended) return { status: "completed", sessionId: session };
      return { status: "failed", sessionId: session, error: "Claude Code ended without a result." };
    } catch (cause) {
      if (signal.aborted) return { status: "interrupted", sessionId: session };
      if (ended) return { status: "completed", sessionId: session };
      return { status: "failed", sessionId: session, error: cause instanceof Error ? cause.message : String(cause) };
    } finally {
      over = true;
      clearTimeout(quiet);
      input.end();
      signal.removeEventListener("abort", abort);
    }
  }

  private remember(session: string, updates: PermissionUpdate[]) {
    const grant = this.grants.get(session) ?? { tools: new Set<string>() };
    for (const update of updates) {
      if (update.type === "addRules" && update.behavior === "allow")
        for (const rule of update.rules) grant.tools.add(rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName);
      else if (update.type === "setMode") grant.mode = update.mode;
    }
    this.grants.set(session, grant);
  }

  private granted(session: string | null): Pick<Options, "allowedTools" | "permissionMode"> {
    const grant = session ? this.grants.get(session) : undefined;
    return {
      permissionMode: grant?.mode ?? "default",
      ...(grant?.tools.size ? { allowedTools: [...grant.tools] } : {}),
    };
  }
}

interface AskInput {
  questions?: { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }[];
}

/** Claude asks through its AskUserQuestion tool; answers go back keyed by the question text. */
async function answerQuestions(
  input: Record<string, unknown>,
  ask: (questions: Question[]) => Promise<Record<string, string[]>>,
): Promise<PermissionResult> {
  const asked = (input as AskInput).questions ?? [];
  const questions: Question[] = asked.map((question, index) => ({
    id: String(index),
    header: question.header,
    question: question.question,
    options: question.options,
    multiSelect: question.multiSelect,
  }));
  const answers = await ask(questions);
  return {
    behavior: "allow",
    updatedInput: {
      ...input,
      answers: Object.fromEntries(questions.map((question) => [question.question, (answers[question.id] ?? []).join(", ")])),
    },
  };
}

function toolTitle(tool: string): string {
  switch (tool) {
    case "Bash":
      return "Run a command";
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return "Change a file";
    case "WebFetch":
      return "Fetch a web page";
    default:
      return `Use ${tool}`;
  }
}

function toolDetail(tool: string, input: Record<string, unknown>): string {
  if (tool === "Bash" && typeof input.command === "string") return input.command;
  if (typeof input.file_path === "string") return input.file_path;
  if (typeof input.url === "string") return input.url;
  return JSON.stringify(input, null, 2);
}

function activity(tool: string, input: Record<string, unknown>, cwd: string): string {
  if (tool === "Bash" && typeof input.command === "string") return `Running \`${clip(fromFolder(input.command, cwd), 80)}\``;
  if (typeof input.file_path === "string") return `${tool} \`${clip(fromFolder(input.file_path, cwd), 80)}\``;
  if (typeof input.pattern === "string") return `${tool} \`${clip(input.pattern, 60)}\``;
  return tool;
}

/** Claude Code's own wording for a missing or expired login is for its owner, not the people in Discord. */
export function explainError(error: string, executable = "claude"): string {
  if (/not logged in|please run \/login|invalid api key|oauth token (has )?expired|authentication_failed|failed to authenticate|claude auth login|credit balance is too low/i.test(error))
    return `Claude Code isn't signed in on this machine. Its owner needs to ${claudeSignIn(executable)} there, and then mention me again.`;
  return error;
}
