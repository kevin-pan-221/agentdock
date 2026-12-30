import type { Ceiling, Effort, ModelOption, Provider, TurnHandlers, TurnResult, Usage } from "../agents/types.js";
import type { Changes } from "../changes.js";
import type { Attachment } from "../files.js";

export interface HostTurn {
  /** A project name from `projects()`; the host maps it to a folder itself. */
  project: string;
  sessionId: string | null;
  prompt: string;
  /** null for the agent's default model. */
  model?: string | null;
  /** null for the agent's default effort. */
  effort?: Effort | null;
  handlers: TurnHandlers;
  signal: AbortSignal;
}

/** A machine that runs agents: AgentDock's own, or someone's connected over the network. */
export interface AgentHost {
  readonly online: boolean;
  /** The most this machine lets agents do; for other machines, what its connector reported. */
  readonly allows: Ceiling;
  projects(): Promise<string[]>;
  /** A path inside a project, or a worktree of it, from the project's name on ("web/src/a.ts"); undefined for one that's elsewhere. */
  inProject(project: string, path: string): string | undefined;
  runTurn(provider: Provider, turn: HostTurn): Promise<TurnResult>;
  models(provider: Provider): Promise<ModelOption[]>;
  /** Makes a new directory in the machine's projects folder; rejects with why it can't. */
  createProject(name: string): Promise<string>;
  /** Copies a GitHub repo ("owner/name" or its link) into the projects folder; rejects with why it can't. */
  cloneProject(spec: string): Promise<string>;
  /** Its chip, memory, system and apps, in a line for other people's agents to read. */
  machine?(): Promise<string>;
  /** undefined when the agent's CLI doesn't report usage. */
  usage(provider: Provider): Promise<Usage | undefined>;
  /** Saves files people attached into the project, returning their paths relative to it. */
  saveAttachments(project: string, files: Attachment[]): Promise<{ saved: string[]; problems: string[] }>;
  /** A file an agent asked to post, from inside the project, or why it can't be. */
  /**
   * Makes a thread its own git worktree of a project, on branch `agentdock/<threadId>`, so it can
   * change it while another thread does; `<threadId>-<agentId>` makes one agent's in a thread.
   * It starts from the last commit of `from` (a working copy of the project; the project itself by
   * default). Returns the project name that works in it, or why it can't.
   */
  worktree?(project: string, threadId: string, from?: string): Promise<{ project: string; branch: string } | string>;
  /**
   * Removes a thread's worktree when nothing in it is uncommitted; its branch stays, so a later
   * `worktree` call brings it back at the same path. Returns why it was kept, if it was.
   */
  removeWorktree?(project: string, threadId: string): Promise<string | undefined>;
  /** Notes how a project's files stand; call what it returns, once, for what changed since. undefined when it isn't a git repository. */
  trackChanges?(project: string): Promise<(() => Promise<Changes | undefined>) | undefined>;
  readShared(project: string, path: string): Promise<{ name: string; data: Buffer } | string>;
}
