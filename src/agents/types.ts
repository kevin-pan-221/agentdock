import { basename } from "node:path";

export const PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_NAMES: Record<Provider, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

/** Something the agent wants to do that needs the owner's permission first. */
export interface ApprovalRequest {
  /** Short label, e.g. "Run a command" or "Edit files". */
  title: string;
  /** What sort of action it is, so an agent's owner can let some kinds through without asking. */
  kind?: "command" | "edit" | "other";
  /** What exactly will happen: the command, the files, or the tool input. */
  detail: string;
  reason?: string;
}

export type ApprovalDecision = "allow" | "allow_for_task" | "deny";

export interface Question {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

/** Answers by question ID; free-text answers are a single entry. */
export type Answers = Record<string, string[]>;

export interface TurnHandlers {
  /** Streamed assistant text, in order. */
  onText(delta: string): void;
  /** The model actually answering, once the CLI says (it may differ from what was asked for). */
  onModel?(model: string): void;
  /** A one-line summary of a tool call, e.g. "Running `npm test`". */
  onActivity(summary: string): void;
  /** A picture a browser tool returned, such as a screenshot of the page the agent is on. */
  onImage?(image: ToolImage): void;
  /** Called once a running turn can take more messages (Claude Code, Codex); `send` resolves false when it couldn't. */
  steerable?(send: (text: string) => Promise<boolean>): void;
  approve(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>;
  ask(questions: Question[], signal: AbortSignal): Promise<Answers>;
}

/** An image from a tool's result, decoded. */
export interface ToolImage {
  data: Buffer;
  mediaType: string;
}

export interface TurnResult {
  status: "completed" | "interrupted" | "failed";
  /** The agent's session ID, to continue the conversation on the next turn. */
  sessionId: string | null;
  error?: string;
  /** The provider refuses what the session holds, so every later turn in it would fail the same way. */
  broken?: boolean;
}

/**
 * What a bot's agents may do, for everyone who can use it: `read` withholds every tool that
 * changes anything; the rest decide which actions need approval in the thread.
 */
export const LEVELS = ["read", "ask", "edits", "full"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_NAMES: Record<Level, { label: string; description: string }> = {
  read: { label: "Read only", description: "Look at files and answer; nothing that changes anything" },
  ask: { label: "Ask first", description: "Every command and file change needs approval" },
  edits: { label: "Edits OK", description: "File changes go ahead; commands still ask" },
  full: { label: "Full", description: "Never asks" },
};

/** The lower of two levels: what's set in Discord, held to the cap set on the machine. */
export function capLevel(level: Level, max: Level | undefined): Level {
  return max && LEVELS.indexOf(max) < LEVELS.indexOf(level) ? max : level;
}

/** What a runner's CLI is started with: everything, or only tools that read. */
export type Ceiling = "read" | "edits" | "full";

export interface ModelOption {
  /** What the agent's CLI takes as its model. */
  value: string;
  label: string;
  /** What the agent uses when its owner hasn't picked a model here. */
  isDefault?: boolean;
}

/** Marks the model an agent's own settings pick as its default, listing it when its CLI doesn't. */
export function withDefault(models: ModelOption[], value: string | undefined): ModelOption[] {
  if (!value) return models;
  const listed = models.some((model) => model.value === value) ? models : [...models, { value, label: value }];
  return listed.map((model) => ({ ...model, isDefault: model.value === value }));
}

/** How much of a subscription's limits are used, as the agent's own CLI reports it. */
export interface Usage {
  /** e.g. "max" or "plus", when the CLI says. */
  plan?: string;
  windows: { label: string; usedPercent: number; resetsAt?: number }[];
}

/** How hard the agent thinks: lower answers faster. Codex and Claude Code take it; Antigravity has no such setting. */
export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];
export const HAS_EFFORT: readonly Provider[] = ["claude", "codex"];

export interface TurnOptions {
  /** Continue this session; omit to start a new one. */
  sessionId: string | null;
  /** The model to use; null for the CLI's default. */
  model?: string | null;
  /** null for the CLI's default. */
  effort?: Effort | null;
  /** The machine's ceiling, for runners whose CLI can be held to it directly. */
  ceiling?: Ceiling;
  cwd: string;
  prompt: string;
  handlers: TurnHandlers;
  signal: AbortSignal;
}

export interface AgentRunner {
  runTurn(options: TurnOptions): Promise<TurnResult>;
  /** The models this machine's login can use. */
  models?(): Promise<ModelOption[]>;
  /** Subscription usage, when the CLI exposes it. */
  usage?(): Promise<Usage | undefined>;
  close?(): Promise<void>;
}

/** A path or command as a step shows it: from the working directory's name on, so shortening it doesn't leave only the path there. */
export function fromFolder(text: string, cwd: string): string {
  return text.replaceAll(cwd, basename(cwd));
}

/** Keeps a summary readable in a single Discord line. */
export function clip(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
