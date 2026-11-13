import type { Provider, TurnHandlers, TurnResult } from "../agents/types.js";

export interface HostTurn {
  /** A project name from `projects()`; the host maps it to a folder itself. */
  project: string;
  sessionId: string | null;
  prompt: string;
  handlers: TurnHandlers;
  signal: AbortSignal;
}

/** A machine that runs agents: AgentDock's own, or someone's connected over the network. */
export interface AgentHost {
  readonly online: boolean;
  projects(): Promise<string[]>;
  runTurn(provider: Provider, turn: HostTurn): Promise<TurnResult>;
}
