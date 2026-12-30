import type { AgentRunner, Ceiling, Level, ModelOption, Provider, TurnResult, Usage } from "../agents/types.js";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { githubRepo, trackChanges } from "../changes.js";
import { NO_DIRECTORY } from "../directories.js";
import { readShared, saveAttachments, type Attachment } from "../files.js";
import { describeMachine } from "../machine.js";
import type { Projects } from "../projects.js";
import type { AgentHost, HostTurn } from "./types.js";

/** Runs agents on this machine, inside the projects folder. */
/**
 * Where a new copy of a thread starts when another machine already pushed the thread's branch:
 * that branch, fetched, unless this copy has commits it lacks. Without it, a machine whose
 * checkout is old starts its agents on old code.
 */
async function sharedStart(repo: string, threadId: string): Promise<string | undefined> {
  const shared = `agentdock/${threadId.split("-")[0]}`;
  const ref = `refs/remotes/origin/${shared}`;
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", repo, ...args], { timeout: 15_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  try {
    await git("fetch", "-q", "origin", `+refs/heads/${shared}:${ref}`);
    await git("merge-base", "--is-ancestor", "HEAD", ref);
    return ref;
  } catch {
    return undefined;
  }
}

export class LocalHost implements AgentHost {
  readonly online = true;

  constructor(
    private readonly runners: Partial<Record<Provider, AgentRunner>>,
    private readonly folders: Projects,
    /** The bot's level, read at each turn so a change in /agents applies from the next one. */
    private readonly level: () => Level = () => "ask",
    /** Where agents work when a thread needs no directory. */
    private readonly scratch?: string,
    /** Where threads get their own worktrees, as `<threadId>/<project>` so paths still read from the project's name. */
    private readonly worktrees?: string,
  ) {}

  async worktree(project: string, threadId: string, from = project): Promise<{ project: string; branch: string } | string> {
    // `from` shares the project's repository, so a branch made there is the project's too.
    const folder = this.folders.get(project) && (from === project || from.startsWith(`${project}@`)) ? this.folder(from) : undefined;
    if (!folder || !this.worktrees || !/^\d+(?:-[a-z0-9]+)?$/.test(threadId)) return "there's nowhere to put one";
    if (!existsSync(join(folder.path, ".git"))) return "it isn't a git repository";
    const path = join(this.worktrees, threadId, project);
    const branch = `agentdock/${threadId}`;
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      const git = (...args: string[]) => promisify(execFile)("git", ["-C", folder.path, "worktree", "add", "-q", ...args], { timeout: 60_000 });
      // The branch is left over when a worktree was deleted by hand; it carries on from there.
      const failed = await git("-b", branch, path, (await sharedStart(folder.path, threadId)) ?? "HEAD")
        .catch(() => git(path, branch))
        .then(
          () => undefined,
          (error: { stderr?: string }) => error.stderr?.trim() || "git couldn't make one",
        );
      if (failed) return failed;
    }
    return { project: `${project}@${threadId}`, branch };
  }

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

  inProject(project: string, path: string): string | undefined {
    const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    const folder = this.folders.get(project)?.path;
    if (folder && `${full}/`.startsWith(`${folder}/`)) return `${project}${full.slice(folder.length)}`;
    if (!this.worktrees || !full.startsWith(`${this.worktrees}/`)) return undefined;
    // `<threadId>/<project>/…`
    const rest = full.slice(this.worktrees.length + 1).split("/").slice(1).join("/");
    return `${rest}/`.startsWith(`${project}/`) ? rest : undefined;
  }

  async cloneProject(spec: string): Promise<string> {
    const cloned = await this.folders.clone(spec);
    if (typeof cloned === "string") throw new Error(cloned);
    return cloned.name;
  }

  async createProject(name: string): Promise<string> {
    const created = this.folders.create(name);
    if (typeof created === "string") throw new Error(created);
    return created.name;
  }

  async publishProject(name: string) {
    return this.folders.publish(name);
  }

  async models(provider: Provider): Promise<ModelOption[]> {
    return (await this.runners[provider]?.models?.()) ?? [];
  }

  machine(): Promise<string> {
    return describeMachine();
  }

  async usage(provider: Provider): Promise<Usage | undefined> {
    return this.runners[provider]?.usage?.();
  }

  async saveAttachments(project: string, files: Attachment[]) {
    const folder = this.folder(project);
    if (!folder) return { saved: [], problems: [`there's no project folder called \`${project}\` here`] };
    return saveAttachments(folder.path, files);
  }

  async readShared(project: string, path: string) {
    const folder = this.folder(project);
    return folder ? readShared(folder.path, path) : `there's no project folder called \`${project}\` here`;
  }

  /** A project's GitHub repository, "owner/name", when it has one. */
  async githubRepo(project: string): Promise<string | undefined> {
    const folder = this.folder(project);
    return folder && githubRepo(folder.path);
  }

  async trackChanges(project: string) {
    const folder = this.folder(project);
    return folder && trackChanges(folder.path);
  }

  async removeWorktree(project: string, threadId: string): Promise<string | undefined> {
    const folder = this.folders.get(project);
    if (!folder || !this.worktrees) return "its repository is gone";
    const path = join(this.worktrees, threadId, project);
    if (!existsSync(path)) return undefined;
    const run = promisify(execFile);
    // Ignored files (dependencies, builds) don't count; anything else uncommitted would be lost.
    const changes = await run("git", ["--no-optional-locks", "-C", path, "status", "--porcelain"], { timeout: 60_000 }).then(
      ({ stdout }) => stdout.trim(),
      () => "unreadable",
    );
    if (changes) return "it has uncommitted changes";
    const failed = await run("git", ["-C", folder.path, "worktree", "remove", path], { timeout: 60_000 }).then(
      () => undefined,
      (error: { stderr?: string }) => error.stderr?.trim() || "git couldn't remove it",
    );
    if (failed) return failed;
    try {
      rmdirSync(dirname(path));
    } catch {
      // Not empty: the thread has a worktree of another directory too.
    }
    return undefined;
  }

  private folder(project: string): { path: string } | undefined {
    if (project === NO_DIRECTORY && this.scratch) {
      mkdirSync(this.scratch, { recursive: true });
      return { path: this.scratch };
    }
    const worktree = /^(.+)@(\d+(?:-[a-z0-9]+)?)$/.exec(project);
    // Only a real project's name, so the key can't point anywhere else.
    if (worktree && this.worktrees && !this.folders.get(project) && this.folders.get(worktree[1]!)) {
      const path = join(this.worktrees, worktree[2]!, worktree[1]!);
      return existsSync(path) ? { path } : undefined;
    }
    return this.folders.get(project);
  }

  async runTurn(provider: Provider, { project, sessionId, prompt, model, effort, handlers, signal }: HostTurn): Promise<TurnResult> {
    const runner = this.runners[provider];
    if (!runner) return { status: "failed", sessionId, error: `This machine doesn't share ${provider}.` };
    const folder = this.folder(project);
    if (!folder) return { status: "failed", sessionId, error: `There's no project folder called \`${project}\` here.` };
    const ceiling = this.allows;
    return runner.runTurn({
      cwd: folder.path,
      sessionId,
      prompt,
      model: model ?? null,
      effort: effort ?? null,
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
