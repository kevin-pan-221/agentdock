import {
  query as sdkQuery,
  type CanUseTool,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { clip, type AgentRunner, type Question, type TurnOptions, type TurnResult } from "./types.js";

type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

/**
 * Runs Claude Code through the Claude Agent SDK, which drives the user's own Claude Code
 * installation and its local login. Tool permissions come back through `approve`.
 */
export class ClaudeRunner implements AgentRunner {
  /** "Approve for this task" grants, per session. Kept in memory so nothing is written to the workspace's settings. */
  private readonly grants = new Map<string, { tools: Set<string>; mode?: PermissionMode }>();

  constructor(
    private readonly model: string | undefined,
    private readonly query: QueryFn = sdkQuery,
  ) {}

  async runTurn({ sessionId, cwd, prompt, handlers, signal }: TurnOptions): Promise<TurnResult> {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener("abort", abort, { once: true });
    let session = sessionId;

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
        prompt,
        options: {
          cwd,
          abortController,
          canUseTool,
          includePartialMessages: true,
          ...(session ? { resume: session } : {}),
          ...this.granted(session),
          ...(this.model ? { model: this.model } : {}),
        },
      });
      for await (const message of messages) {
        if ("session_id" in message && typeof message.session_id === "string") session = message.session_id;
        if (message.type === "stream_event" && message.parent_tool_use_id === null) {
          const event = message.event;
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") handlers.onText(event.delta.text);
        } else if (message.type === "assistant" && message.parent_tool_use_id === null) {
          for (const block of message.message.content) {
            if (block.type === "tool_use" && block.name !== "AskUserQuestion")
              handlers.onActivity(activity(block.name, block.input as Record<string, unknown>));
          }
        } else if (message.type === "result") {
          if (signal.aborted) return { status: "interrupted", sessionId: session };
          if (message.subtype === "success" && !message.is_error) return { status: "completed", sessionId: session };
          const error = message.subtype === "success" ? message.result : message.errors.join("\n");
          return { status: "failed", sessionId: session, error: error || message.subtype };
        }
      }
      return signal.aborted
        ? { status: "interrupted", sessionId: session }
        : { status: "failed", sessionId: session, error: "Claude Code ended without a result." };
    } catch (cause) {
      if (signal.aborted) return { status: "interrupted", sessionId: session };
      return { status: "failed", sessionId: session, error: cause instanceof Error ? cause.message : String(cause) };
    } finally {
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

function activity(tool: string, input: Record<string, unknown>): string {
  if (tool === "Bash" && typeof input.command === "string") return `Running \`${clip(input.command, 80)}\``;
  if (typeof input.file_path === "string") return `${tool} \`${clip(input.file_path, 80)}\``;
  if (typeof input.pattern === "string") return `${tool} \`${clip(input.pattern, 60)}\``;
  return tool;
}
