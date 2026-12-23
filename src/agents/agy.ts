import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveCommand } from "./locate.js";
import { clip, fromFolder, type AgentRunner, type ApprovalRequest, type ModelOption, type TurnHandlers, type TurnOptions, type TurnResult } from "./types.js";

type Json = Record<string, unknown>;

/** What a follow-up step may do without asking: file changes only, or everything. */
type Grant = "edits" | "all";

/** Approval rounds in one turn; a model that keeps hitting new refusals gets cut off here. */
const MAX_ROUNDS = 4;
const STDERR_LINES = 20;

/**
 * The `agy` command to run Antigravity with, when this machine has it. A runtime folder given
 * with --antigravity-path means the ACP runtime was asked for, so the CLI isn't used then.
 */
export function findAgy(settings: { agyPath?: string; antigravityPath?: string }): string | undefined {
  if (settings.antigravityPath && !settings.agyPath) return undefined;
  return resolveCommand(settings.agyPath, "agy");
}

interface Refusal {
  kind: "command" | "edit" | "other";
  detail: string;
}

interface Step {
  status: TurnResult["status"];
  sessionId: string | null;
  error?: string;
  refused: Refusal[];
}

/**
 * Runs Antigravity through Google's `agy` CLI in print mode, signed in with the machine owner's
 * own `agy` login. It needs no separate runtime or sign-in, and works where the ACP runtime
 * doesn't start (the Intel Mac build hangs before it can show a sign-in link).
 *
 * Headless `agy` can't pause a turn to ask: it refuses the command or file change and says so.
 * So a refusal is put to the thread for approval afterwards, and on a yes the same conversation
 * carries on with that kind of action allowed.
 */
export class AgyCliRunner implements AgentRunner {
  /** "Approve for this task" grants, per conversation, in memory only. */
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly command: string) {}

  async models(): Promise<ModelOption[]> {
    const output = await capture(this.command, ["models"]);
    return output
      .split("\n")
      .map((line) => line.split("\t").map((part) => part.trim()))
      .filter(([value, label]) => value && label)
      .map(([value, label]) => ({ value: value!, label: label! }));
  }

  async runTurn({ sessionId, cwd, prompt, handlers, signal, model, ceiling = "full" }: TurnOptions): Promise<TurnResult> {
    if (model) handlers.onModel?.(model);
    let session = sessionId;
    let grant = ceiling === "full" && session ? this.grants.get(session) : undefined;
    let text = prompt;
    let wroteText = false;
    const counting: TurnHandlers = {
      ...handlers,
      onText: (delta) => {
        wroteText = true;
        handlers.onText(delta);
      },
    };
    for (let round = 0; ; round++) {
      const step = await this.step({ cwd, prompt: text, session, model, grant, handlers: counting, signal });
      session = step.sessionId ?? session;
      if (step.status !== "completed") return { status: step.status, sessionId: session, ...(step.error ? { error: step.error } : {}) };
      // Read only never offers anything for approval; it stays refused.
      if (!step.refused.length || ceiling === "read") return { status: "completed", sessionId: session };
      if (round + 1 >= MAX_ROUNDS) return { status: "failed", sessionId: session, error: `Antigravity kept asking for permission (${MAX_ROUNDS} times); stopped here.` };

      const needs: Grant = step.refused.some((refusal) => refusal.kind !== "edit") ? "all" : "edits";
      const decision = await handlers.approve(approvalFor(step.refused, needs), signal);
      if (signal.aborted) return { status: "interrupted", sessionId: session };
      if (decision === "deny") return { status: "completed", sessionId: session };
      grant = needs;
      if (decision === "allow_for_task" && session) this.grants.set(session, needs);
      if (wroteText) handlers.onText("\n\n");
      text = `The user approved what was refused just now:\n${step.refused.map((refusal) => refusal.detail).join("\n")}\nGo ahead with it and finish the task.`;
    }
  }

  private step(options: { cwd: string; prompt: string; session: string | null; model?: string | null; grant?: Grant; handlers: TurnHandlers; signal: AbortSignal }): Promise<Step> {
    const { cwd, prompt, model, grant, handlers, signal } = options;
    let session = options.session;
    const args = ["-p", prompt, "--output-format", "stream-json"];
    if (session) args.push("--conversation", session);
    if (model) args.push("--model", model);
    if (grant === "edits") args.push("--mode", "accept-edits");
    if (grant === "all") args.push("--dangerously-skip-permissions");

    return new Promise<Step>((resolve) => {
      if (signal.aborted) return resolve({ status: "interrupted", sessionId: session, refused: [] });
      const child = spawn(this.command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      const refused: Refusal[] = [];
      /** Every tool call this step, to name what the result says was refused. */
      const calls: (Refusal & { tool: string })[] = [];
      const stderr: string[] = [];
      let result: Json | undefined;
      let textStep: number | undefined;
      let needsBreak = false;
      let settled = false;
      const finish = (step: Step) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", stop);
        resolve(step);
      };
      const stop = () => child.kill();
      signal.addEventListener("abort", stop, { once: true });

      createInterface({ input: child.stderr }).on("line", (line) => {
        stderr.push(line);
        if (stderr.length > STDERR_LINES) stderr.shift();
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        let event: Json;
        try {
          event = JSON.parse(line) as Json;
        } catch {
          return;
        }
        if (typeof event.conversation_id === "string") session = event.conversation_id;
        if (event.event === "result") {
          result = (event.result ?? {}) as Json;
          if (typeof result.conversation_id === "string") session = result.conversation_id;
          return;
        }
        if (event.event !== "step_update") return;
        const update = (event.step_update ?? {}) as Json;
        if (update.step_type === "agent_response" && typeof update.text_delta === "string" && update.text_delta) {
          // A reply that resumes after a tool call starts a new paragraph.
          if (needsBreak || (textStep !== undefined && textStep !== update.step_index)) handlers.onText("\n\n");
          needsBreak = false;
          textStep = update.step_index as number;
          handlers.onText(update.text_delta);
        } else if (update.step_type === "tool") {
          const tool = String(update.tool_name ?? "a tool");
          const info = (update.tool_info ?? {}) as Json;
          const params = (info.parameters ?? {}) as Json;
          if (update.state === "ACTIVE") {
            if (textStep !== undefined) needsBreak = true;
            calls.push({ tool, kind: toolKind(tool), detail: toolDetail(tool, params) });
            handlers.onActivity(activity(tool, params, cwd));
          } else if (update.state === "ERROR" && /permission/i.test(String((info.error as Json | undefined)?.message ?? ""))) {
            refused.push({ kind: toolKind(tool), detail: toolDetail(tool, params) });
          }
        }
      });

      child.on("error", (error) => finish({ status: "failed", sessionId: session, error: `Could not start agy: ${error.message}`, refused }));
      child.on("close", (code) => {
        if (signal.aborted) return finish({ status: "interrupted", sessionId: session, refused });
        if (!result) {
          const why = stderr.join("\n").trim();
          return finish({ status: "failed", sessionId: session, error: why ? clip(why, 400) : `agy exited (code ${code}) without a result.`, refused });
        }
        if (result.status !== "SUCCESS") {
          const why = typeof result.error === "string" ? result.error : typeof result.response === "string" && result.response ? result.response : `agy finished with ${String(result.status)}.`;
          return finish({ status: "failed", sessionId: session, error: why, refused });
        }
        // The result lists every refusal, including ones whose step didn't show as an error;
        // name each by the tool call it was, where there was one.
        for (const denied of (result.denied_actions ?? []) as { action?: string; display_name?: string }[]) {
          const kind = toolKind(denied.action ?? "");
          if (refused.some((refusal) => refusal.kind === kind)) continue;
          const matching = calls.filter((call) => call.tool === denied.action || call.kind === kind);
          if (matching.length) refused.push(...matching.map(({ kind: callKind, detail }) => ({ kind: callKind, detail })));
          else refused.push({ kind, detail: denied.display_name ?? denied.action ?? "an action" });
        }
        finish({ status: "completed", sessionId: session, refused });
      });
    });
  }
}

function approvalFor(refused: Refusal[], needs: Grant): ApprovalRequest {
  const kind = refused.some((refusal) => refusal.kind === "command") ? "command" : needs === "edits" ? "edit" : "other";
  return {
    title: kind === "command" ? "Run a command" : kind === "edit" ? "Change files" : "Use a tool",
    kind,
    detail: refused.map((refusal) => refusal.detail).join("\n"),
    // agy's headless mode allows by kind, not one action at a time.
    reason:
      needs === "edits"
        ? "Antigravity's CLI can't approve one change at a time: this lets it change files for the rest of this step."
        : "Antigravity's CLI can't approve one action at a time: this lets it run commands and change files for the rest of this step.",
  };
}

function toolKind(tool: string): Refusal["kind"] {
  if (/command|terminal|shell/i.test(tool)) return "command";
  if (/write|edit|replace|delete|move|file_content/i.test(tool)) return "edit";
  return "other";
}

function toolDetail(tool: string, params: Json): string {
  for (const key of ["CommandLine", "command_line", "command", "Path", "AbsolutePath", "TargetFile", "path", "file_path", "url"])
    if (typeof params[key] === "string" && params[key]) return params[key] as string;
  return Object.keys(params).length ? `${tool} ${JSON.stringify(params)}` : tool;
}

function activity(tool: string, params: Json, cwd: string): string {
  if (typeof params.CommandLine === "string") return `Running \`${clip(fromFolder(params.CommandLine, cwd), 80)}\``;
  const target = ["Path", "AbsolutePath", "TargetFile", "path", "url"].map((key) => params[key]).find((value) => typeof value === "string" && value);
  return target ? `${tool} \`${clip(fromFolder(String(target), cwd), 80)}\`` : tool;
}

/** Runs a quick `agy` subcommand and returns what it printed. */
function capture(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`agy ${args.join(" ")} exited with code ${code}.`))));
  });
}
