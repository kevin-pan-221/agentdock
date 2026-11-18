import type { AgentRunner, Ceiling, Level, ModelOption, Provider, TurnResult, Usage } from "../agents/types.js";
import type { Projects } from "../projects.js";
import type { AgentHost, HostTurn } from "./types.js";

/** Runs agents on this machine, inside the projects folder. */
export class LocalHost implements AgentHost {
  readonly online = true;

  constructor(
    private readonly runners: Partial<Record<Provider, AgentRunner>>,
    private readonly folders: Projects,
    /** The bot's level, read at each turn so a change in /agents applies from the next one. */
    private readonly level: () => Level = () => "ask",
  ) {}

  /** Read only withholds every tool that changes anything; other levels work through approvals. */
  get allows(): Ceiling {
    return this.level() === "read" ? "read" : "full";
  }

  get providers(): Provider[] {
    return Object.keys(this.runners) as Provider[];
  }

  async projects(): Promise<string[]> {
    return this.folders.list().map((project) => project.name);
  }

  async createProject(name: string): Promise<string> {
    const created = this.folders.create(name);
    if (typeof created === "string") throw new Error(created);
    return created.name;
  }

  async models(provider: Provider): Promise<ModelOption[]> {
    return (await this.runners[provider]?.models?.()) ?? [];
  }

  async usage(provider: Provider): Promise<Usage | undefined> {
    return this.runners[provider]?.usage?.();
  }

  async runTurn(provider: Provider, { project, sessionId, prompt, model, handlers, signal }: HostTurn): Promise<TurnResult> {
    const runner = this.runners[provider];
    if (!runner) return { status: "failed", sessionId, error: `This machine doesn't share ${provider}.` };
    const folder = this.folders.get(project);
    if (!folder) return { status: "failed", sessionId, error: `There's no project folder called \`${project}\` here.` };
    const ceiling = this.allows;
    return runner.runTurn({
      cwd: folder.path,
      sessionId,
      prompt,
      model: model ?? null,
      ceiling,
      signal,
      handlers: {
        ...handlers,
        // At read only, anything that would change something is refused, never offered for approval.
        approve: (request, approvalSignal) =>
          ceiling === "read" ? Promise.resolve("deny") : handlers.approve(request, approvalSignal),
      },
    });
  }

  async close() {
    await Promise.all(Object.values(this.runners).map((runner) => runner.close?.()));
  }
}
