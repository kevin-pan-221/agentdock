import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { clip, fromFolder, type AgentRunner, type ApprovalDecision, type ModelOption, type TurnOptions, type TurnResult } from "./types.js";
import { agentdock } from "../command.js";

type Json = Record<string, unknown>;

/** What the runtime prints when it needs a Google sign-in. */
const AUTH_PREFIX = "Open the following link to authenticate the ACP server: ";
/**
 * Starting the runtime and opening a session take seconds; past this it's stuck. Prompts aren't
 * bounded: real work can take long, and a stop frees the thread either way.
 */
const SETUP_TIMEOUT_MS = 2 * 60_000;
/** Setup slower than this is logged, to tell runtime start-up apart from the model's own time. */
const SLOW_SETUP_MS = 5_000;
const STDERR_LINES = 20;

/** Google's "verify your account" reply, which Antigravity passes on as if the agent said it. */
export function needsVerifying(text: string): { link?: string } | undefined {
  if (!/^\s*verify your account/i.test(text)) return undefined;
  return { link: /https:\/\/accounts\.google\.com\/[^\s)>\]]+/.exec(text)?.[0] };
}

/** AgentDock's own Antigravity profile, kept apart from any other app's Antigravity login. */
export const ANTIGRAVITY_HOME = join(homedir(), ".agentdock", "antigravity");

export interface AntigravityRuntime {
  executable: string;
  harness: string;
}

const NAMES =
  process.platform === "win32"
    ? { executable: "agy_acp_server.exe", harness: "localharness_external.exe" }
    : { executable: "agy_acp_server.par", harness: "localharness_external" };

/** Finds Google's Antigravity runtime: an explicit path, or AgentDock's own install. It needs its harness binary next to it. */
export function findAntigravity(override?: string): AntigravityRuntime | undefined {
  const folders: string[] = [];
  if (override) folders.push(override.endsWith(NAMES.executable) ? join(override, "..") : override);
  folders.push(join(ANTIGRAVITY_HOME, "runtime"));
  for (const folder of folders) {
    const runtime = { executable: join(folder, NAMES.executable), harness: join(folder, NAMES.harness) };
    if (existsSync(runtime.executable) && existsSync(runtime.harness)) return runtime;
  }
  return undefined;
}

export function antigravitySignedIn(home = ANTIGRAVITY_HOME): boolean {
  return existsSync(join(home, "antigravity-acp", "acp_token.json"));
}

/** Variables that would point the runtime at another account or let it open a browser on its own. */
const STRIPPED_ENV = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
]);

function prepareProfile(home: string): string {
  const acp = join(home, "antigravity-acp");
  const tmp = join(acp, "tmp");
  for (const folder of [home, acp, tmp]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(acp, "settings.json"), `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`);
  return tmp;
}

/**
 * Starts the runtime against AgentDock's profile. While signing in, it may open the browser;
 * otherwise BROWSER is a no-op, so an expired login can't pop a window on a machine
 * someone is driving from Discord.
 */
function launch(runtime: AntigravityRuntime, home: string, browser: "open" | "never"): ChildProcessWithoutNullStreams {
  const tmp = prepareProfile(home);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!STRIPPED_ENV.has(key.toUpperCase())) env[key] = value;
  Object.assign(env, {
    GEMINI_HOME: home,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
    ANTIGRAVITY_HARNESS_PATH: runtime.harness,
    // It unpacks about 1 GB per launch; keep that inside the profile rather than the system temp.
    ...(process.platform === "win32" ? { TEMP: tmp, TMP: tmp } : { TMPDIR: tmp }),
    ...(browser === "never" ? { BROWSER: "true" } : {}),
  });
  return spawn(runtime.executable, process.platform === "linux" ? ["--uid="] : [], { env, stdio: ["pipe", "pipe", "pipe"] });
}

interface SessionListener {
  notification(method: string, params: Json): void;
  request(method: string, params: Json): Promise<unknown>;
}

class RpcError extends Error {}

/**
 * `work`, unless it takes longer than `ms` or `signal` aborts first. Giving up doesn't cancel the
 * request: the runtime is shared, so other sessions on it carry on.
 */
export function bounded<T>(work: Promise<T>, ms: number, what: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Antigravity didn't ${what} within ${Math.round(ms / 1000)}s.`)), ms);
    timer.unref?.();
    const stop = () => reject(new Error("Stopped."));
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    });
  });
}

/** JSON-RPC over the runtime's stdio, as the Agent Client Protocol (ACP) defines it. */
class AcpConnection {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly sessions = new Map<string, SessionListener>();
  private exited = false;
  /** The runtime's latest stderr lines, for the log when it stalls or stops. */
  private readonly stderr: string[] = [];

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onSignInUrl: (url: string) => void,
  ) {
    // The sign-in link arrives on stderr in current releases and on stdout in some older ones.
    createInterface({ input: child.stderr }).on("line", (line) => {
      if (line.startsWith(AUTH_PREFIX)) return this.onSignInUrl(line.slice(AUTH_PREFIX.length).trim());
      this.stderr.push(line);
      if (this.stderr.length > STDERR_LINES) this.stderr.shift();
    });
    child.on("exit", (code, signal) => {
      if (!this.exited && !this.closing) this.logStderr(`Antigravity's runtime exited (${signal ?? `code ${code}`})`);
      this.fail(new Error("Antigravity stopped unexpectedly."));
    });
    child.on("error", (error) => this.fail(new Error(`Could not start Antigravity: ${error.message}`)));
    // Writing to a runtime that just died fails before "exit" fires; "exit" reports it.
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
  }

  get alive() {
    return !this.exited;
  }

  request<T = Json>(method: string, params: Json): Promise<T> {
    if (this.exited) return Promise.reject(new Error("Antigravity isn't running."));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Json) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  subscribe(sessionId: string, listener: SessionListener): () => void {
    this.sessions.set(sessionId, listener);
    return () => {
      if (this.sessions.get(sessionId) === listener) this.sessions.delete(sessionId);
    };
  }

  private closing = false;

  close() {
    this.closing = true;
    this.child.kill();
  }

  /** Writes what the runtime said lately to the bot's log; it may be the only clue to a stall. */
  logStderr(why: string) {
    console.warn(this.stderr.length ? `${why}. Its last output:\n${this.stderr.join("\n")}` : `${why}.`);
  }

  private fail(error: Error) {
    if (this.exited) return;
    this.exited = true;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
    for (const listener of this.sessions.values()) listener.notification("antigravity/exited", {});
  }

  private send(message: Json) {
    if (!this.exited) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string) {
    if (line.startsWith(AUTH_PREFIX)) return this.onSignInUrl(line.slice(AUTH_PREFIX.length).trim());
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
      if (error) waiting.reject(new RpcError(error.message ?? "Antigravity rejected the request."));
      else waiting.resolve(message.result);
      return;
    }
    const listener = typeof params.sessionId === "string" ? this.sessions.get(params.sessionId) : undefined;
    if (id === undefined) return listener?.notification(method, params);
    const answer = listener ? listener.request(method, params) : Promise.reject(new RpcError(`AgentDock does not handle ${method}.`));
    answer.then(
      (result) => this.send({ jsonrpc: "2.0", id, result }),
      (error: unknown) =>
        this.send({ jsonrpc: "2.0", id, error: { code: -32603, message: error instanceof Error ? error.message : "Declined." } }),
    );
  }
}

const CLIENT = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "agentdock", version: "1.0.0" },
};

/** Starts the runtime, initializes it, and signs in; rejects with `signIn` when a sign-in is needed. */
async function connect(runtime: AntigravityRuntime, home: string, browser: "open" | "never", onSignInUrl?: (url: string) => void) {
  let signInNeeded: ((url: string) => void) | undefined;
  const connection = new AcpConnection(launch(runtime, home, browser), (url) => {
    onSignInUrl?.(url);
    signInNeeded?.(url);
  });
  try {
    await bounded(connection.request("initialize", CLIENT), SETUP_TIMEOUT_MS, "start");
    const signedIn = new Promise<void>((resolve, reject) => {
      if (!onSignInUrl) signInNeeded = () => reject(new Error(`Antigravity isn't signed in on this machine. Run \`${agentdock("login antigravity")}\` there.`));
      connection.request("authenticate", { methodId: "oauth-personal" }).then(() => resolve(), reject);
    });
    // Signing in waits on a person in the browser; otherwise it's as quick as starting.
    await (onSignInUrl ? signedIn : bounded(signedIn, SETUP_TIMEOUT_MS, "sign in"));
    return connection;
  } catch (error) {
    if (connection.alive) connection.logStderr(`Antigravity couldn't start: ${error instanceof Error ? error.message : String(error)}`);
    connection.close();
    throw error;
  }
}

/** Signs this machine in to Antigravity in the browser, for `agentdock login antigravity`. */
export async function signInToAntigravity(runtime: AntigravityRuntime, onUrl: (url: string) => void, home = ANTIGRAVITY_HOME) {
  const connection = await connect(runtime, home, "open", onUrl);
  connection.close();
}

const DECISION_KINDS: Record<ApprovalDecision, string[]> = {
  allow: ["allow_once", "allow_always"],
  allow_for_task: ["allow_always", "allow_once"],
  deny: ["reject_once", "reject_always"],
};

interface ConfigChoice {
  value: string;
  name?: string;
}

/** A session setting; a select's options may come grouped. */
interface ConfigOption {
  id: string;
  type: string;
  currentValue?: string;
  options?: (ConfigChoice | { name?: string; options?: ConfigChoice[] })[];
}

interface PermissionOption {
  optionId: string;
  kind: string;
}

/**
 * Runs Google Antigravity through its ACP runtime, signed in with the machine owner's Google
 * account. One runtime process serves every Antigravity task, as with Codex.
 */
export class AntigravityRunner implements AgentRunner {
  private connection: Promise<AcpConnection> | undefined;
  /** Sessions already open in each runtime process; a new process starts with none. */
  private readonly open = new WeakMap<AcpConnection, Set<string>>();
  /** The model each session is on, for when a turn doesn't name one. */
  private readonly sessionModels = new Map<string, string>();

  constructor(
    private readonly runtime: AntigravityRuntime | undefined,
    private readonly home = ANTIGRAVITY_HOME,
  ) {}

  async close() {
    const connection = await this.connection?.catch(() => undefined);
    connection?.close();
    this.connection = undefined;
  }

  private async start(): Promise<AcpConnection> {
    const current = await this.connection?.catch(() => undefined);
    if (current?.alive) return current;
    if (!this.runtime) throw new Error(`Antigravity isn't installed on this machine. Run \`${agentdock("install antigravity")}\` there.`);
    this.connection = connect(this.runtime, this.home, "never");
    this.connection.catch(() => (this.connection = undefined));
    return this.connection;
  }

  /** Antigravity lists models per session, so this opens a throwaway one to read them. */
  async models(): Promise<ModelOption[]> {
    const connection = await this.start();
    const created = await connection.request<{
      sessionId: string;
      configOptions?: ConfigOption[];
      models?: { currentModelId?: string; availableModels?: { modelId: string; name?: string }[] };
    }>("session/new", { cwd: tmpdir(), mcpServers: [] });
    const model = created.configOptions?.find((option) => option.id === "model" || (option as { category?: string }).category === "model");
    if (model?.type !== "select") {
      // Runtimes that predate session settings list models in a field of their own.
      const legacy = created.models;
      return (legacy?.availableModels ?? []).map((entry) => ({
        value: entry.modelId,
        label: entry.name ?? entry.modelId,
        isDefault: entry.modelId === legacy?.currentModelId,
      }));
    }
    return (model.options ?? [])
      .flatMap((entry) => ("value" in entry ? [entry] : (entry.options ?? [])))
      .map((option) => ({ value: option.value, label: option.name ?? option.value, isDefault: option.value === model.currentValue }));
  }

  async runTurn({ sessionId, cwd, prompt, handlers, signal, model }: TurnOptions): Promise<TurnResult> {
    let connection: AcpConnection | undefined;
    let session = sessionId;
    const setupStarted = Date.now();
    // Each step of setup can be stopped, and gives up if the runtime goes quiet.
    const step = <T>(work: Promise<T>, what: string) => bounded(work, SETUP_TIMEOUT_MS, what, signal);
    try {
      const live = (connection = await step(this.start(), "start"));
      const open = this.open.get(live) ?? new Set<string>();
      this.open.set(live, open);
      // Resuming a session the runtime already has open only costs time.
      if (session && !open.has(session)) {
        try {
          await step(live.request("session/resume", { sessionId: session, cwd, mcpServers: [] }), "reopen this thread's session");
        } catch (error) {
          if (signal.aborted) throw error;
          // The saved session is gone; carry on in a new one rather than failing the task.
          session = null;
        }
      }
      if (!session) {
        const created = await step(live.request<{ sessionId: string; models?: { currentModelId?: string } }>("session/new", { cwd, mcpServers: [] }), "open a session");
        session = created.sessionId;
        if (created.models?.currentModelId) this.sessionModels.set(session, created.models.currentModelId);
      }
      open.add(session);
      const using = model ?? this.sessionModels.get(session);
      if (model) this.sessionModels.set(session, model);
      if (using) handlers.onModel?.(using);
      const opened = session;
      if (model)
        await step(
          live
            .request("session/set_config_option", { sessionId: opened, configId: "model", value: model })
            .catch(() => live.request("session/set_model", { sessionId: opened, modelId: model })),
          "switch models",
        );
    } catch (cause) {
      if (signal.aborted) return { status: "interrupted", sessionId: session };
      const error = cause instanceof Error ? cause.message : String(cause);
      if (connection?.alive) connection.logStderr(`Antigravity setup failed: ${error}`);
      return { status: "failed", sessionId, error };
    }
    if (Date.now() - setupStarted > SLOW_SETUP_MS) console.log(`[Antigravity] setup took ${((Date.now() - setupStarted) / 1000).toFixed(1)}s`);
    const id = session;
    if (signal.aborted) return { status: "interrupted", sessionId: id };
    const turnAbort = new AbortController();
    let wroteText = false;
    /** The start of what it said, enough to recognize Google's "verify your account" reply. */
    let said = "";
    let needsBreak = false;
    let exited = false;

    const unsubscribe = connection.subscribe(id, {
      notification: (method, params) => {
        if (method === "antigravity/exited") {
          exited = true;
          return;
        }
        if (method !== "session/update") return;
        const update = (params.update ?? {}) as Json;
        const content = (update.content ?? {}) as Json;
        if (update.sessionUpdate === "agent_message_chunk" && content.type === "text" && typeof content.text === "string") {
          if (needsBreak) handlers.onText("\n\n");
          needsBreak = false;
          wroteText = true;
          if (said.length < 2000) said += content.text;
          handlers.onText(content.text);
        } else if (update.sessionUpdate === "tool_call") {
          if (wroteText) needsBreak = true;
          handlers.onActivity(activity(update, cwd));
        }
      },
      request: async (method, params) => {
        if (method !== "session/request_permission") throw new RpcError(`AgentDock does not handle ${method}.`);
        const toolCall = (params.toolCall ?? {}) as Json;
        const options = (params.options ?? []) as PermissionOption[];
        const kind = toolKind(toolCall.kind);
        const title =
          kind === "command" ? "Run a command" : kind === "edit" ? "Change files" : typeof toolCall.title === "string" && toolCall.title ? clip(toolCall.title, 100) : "Use a tool";
        const decision = await handlers.approve({ title, kind, detail: toolDetail(toolCall) }, turnAbort.signal);
        if (turnAbort.signal.aborted) return { outcome: { outcome: "cancelled" } };
        const option = DECISION_KINDS[decision].map((kind) => options.find((candidate) => candidate.kind === kind)).find(Boolean);
        return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
      },
    });
    const cancel = () => connection.notify("session/cancel", { sessionId: id });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const { stopReason } = await connection.request<{ stopReason?: string }>("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text: prompt }],
      });
      if (signal.aborted || stopReason === "cancelled") return { status: "interrupted", sessionId: id };
      if (stopReason === "refusal") return { status: "failed", sessionId: id, error: "Antigravity declined this request." };
      const verify = needsVerifying(said);
      if (verify) {
        // The link finishes the owner's Google sign-in, so it goes to their terminal, never to Discord.
        if (verify.link) console.log(`[Antigravity] Google wants this machine's Antigravity account verified. Open this link to do it: ${verify.link}`);
        return {
          status: "failed",
          sessionId: id,
          error: `Google wants Antigravity's account verified before it answers. Its owner can open the link AgentDock printed in its terminal on that machine, or run \`${agentdock("login antigravity")}\` there.`,
        };
      }
      return { status: "completed", sessionId: id };
    } catch (cause) {
      if (signal.aborted) return { status: "interrupted", sessionId: id };
      const error = exited ? "Antigravity stopped unexpectedly." : cause instanceof Error ? cause.message : String(cause);
      return { status: "failed", sessionId: id, error };
    } finally {
      turnAbort.abort();
      signal.removeEventListener("abort", cancel);
      unsubscribe();
    }
  }
}

/** ACP tool kinds: https://agentclientprotocol.com/protocol/tool-calls */
function toolKind(kind: unknown): "command" | "edit" | "other" {
  if (kind === "execute") return "command";
  if (kind === "edit" || kind === "delete" || kind === "move") return "edit";
  return "other";
}

/** What a file tool does, by its ACP kind. */
const FILE_VERBS: Record<string, string> = { read: "Read", edit: "Edit", delete: "Delete", move: "Move", search: "Search" };

/** A step in one line. The runtime's titles leave out the file ("Running view_file"), which it sends beside them. */
function activity(toolCall: Json, cwd: string): string {
  const title = typeof toolCall.title === "string" && toolCall.title ? toolCall.title : String(toolCall.kind ?? "Using a tool");
  const verb = FILE_VERBS[String(toolCall.kind)];
  const paths = Array.isArray(toolCall.locations) ? (toolCall.locations as { path?: string }[]).flatMap(({ path }) => path || []) : [];
  if (verb && paths.length) return `${verb} ${[...new Set(paths)].map((path) => `\`${clip(fromFolder(path, cwd), 80)}\``).join(", ")}`;
  return clip(fromFolder(title, cwd), 100);
}

/** The command or file a tool call is about, for the approval message. */
function toolDetail(toolCall: Json): string {
  const input = (toolCall.rawInput ?? {}) as Json;
  for (const key of ["CommandLine", "command_line", "command", "path", "file_path", "url"])
    if (typeof input[key] === "string" && input[key]) return input[key] as string;
  const locations = Array.isArray(toolCall.locations) ? (toolCall.locations as { path?: string }[]) : [];
  if (locations.length) return locations.map((location) => location.path).filter(Boolean).join("\n");
  return Object.keys(input).length ? JSON.stringify(input, null, 2) : String(toolCall.title ?? "(no details)");
}
