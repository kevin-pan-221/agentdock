import type { AgentRunner, Provider, TurnResult } from "../agents/types.js";
import type { Projects } from "../projects.js";
import type { AgentHost, HostTurn } from "./types.js";

/** Runs agents on this machine, inside the projects folder. */
export class LocalHost implements AgentHost {
  readonly online = true;

  constructor(
    private readonly runners: Partial<Record<Provider, AgentRunner>>,
    private readonly folders: Projects,
  ) {}

  get providers(): Provider[] {
    return Object.keys(this.runners) as Provider[];
  }

  async projects(): Promise<string[]> {
    return this.folders.list().map((project) => project.name);
  }

  async runTurn(provider: Provider, { project, sessionId, prompt, handlers, signal }: HostTurn): Promise<TurnResult> {
    const runner = this.runners[provider];
    if (!runner) return { status: "failed", sessionId, error: `This machine doesn't share ${provider}.` };
    const folder = this.folders.get(project);
    if (!folder) return { status: "failed", sessionId, error: `There's no project folder called \`${project}\` here.` };
    return runner.runTurn({ cwd: folder.path, sessionId, prompt, handlers, signal });
  }

  async close() {
    await Promise.all(Object.values(this.runners).map((runner) => runner.close?.()));
  }
}
