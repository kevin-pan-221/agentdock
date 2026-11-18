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
  approve(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>;
  ask(questions: Question[], signal: AbortSignal): Promise<Answers>;
}

export interface TurnResult {
  status: "completed" | "interrupted" | "failed";
  /** The agent's session ID, to continue the conversation on the next turn. */
  sessionId: string | null;
  error?: string;
}

/**
 * The most a machine lets agents do, set by whoever runs it and enforced there, whatever
 * AgentDock approves: `read` (look and answer), `edits` (also change files), `full` (also run
 * commands and other tools).
 */
export const CEILINGS = ["read", "edits", "full"] as const;
export type Ceiling = (typeof CEILINGS)[number];

export const CEILING_NAMES: Record<Ceiling, string> = {
  read: "reading only",
  edits: "reading and editing files, no commands",
  full: "everything, with approval",
};

/** Whether a machine with this ceiling lets a request go on to be approved at all. */
export function withinCeiling(ceiling: Ceiling, kind: ApprovalRequest["kind"]): boolean {
  if (ceiling === "full") return true;
  return ceiling === "edits" && kind === "edit";
}

export interface ModelOption {
  /** What the agent's CLI takes as its model. */
  value: string;
  label: string;
  isDefault?: boolean;
}

/** How much of a subscription's limits are used, as the agent's own CLI reports it. */
export interface Usage {
  /** e.g. "max" or "plus", when the CLI says. */
  plan?: string;
  windows: { label: string; usedPercent: number; resetsAt?: number }[];
}

export interface TurnOptions {
  /** Continue this session; omit to start a new one. */
  sessionId: string | null;
  /** The model to use; null for the CLI's default. */
  model?: string | null;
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

/** Keeps a summary readable in a single Discord line. */
export function clip(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
