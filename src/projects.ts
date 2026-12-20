import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { parseRepo } from "./alerts.js";
import { githubRepo } from "./changes.js";
import { basename, join, sep } from "node:path";
import { agentdock } from "./command.js";

const BUNDLE = /\.(?:app|bundle|framework|xcodeproj|xcworkspace)$/i;

/** Runs a command to completion without a terminal, so it can't stop to ask for a password. */
async function runQuietly(command: string, args: string[]): Promise<void> {
  await promisify(execFile)(command, args, { timeout: 10 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
}

/** gh's output, without a terminal. */
async function gh(args: string[]): Promise<string> {
  return (await promisify(execFile)("gh", args, { timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: "1" } })).stdout.trim();
}

/** The last line of what a failed command said. */
function failure(error: unknown): string {
  return (error as { stderr?: string }).stderr?.trim().split("\n").at(-1) || (error instanceof Error ? error.message : String(error));
}

const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/;

/** This machine's GitHub login, when `gh` has one. */
export async function githubLogin(run = gh): Promise<string | undefined> {
  const login = await run(["api", "user", "--jq", ".login"]).catch(() => "");
  return LOGIN.test(login) ? login : undefined;
}

/** Invites a GitHub login to push to `repo`; true when it was invited (or already could). */
export async function inviteToRepo(repo: string, login: string, run = gh): Promise<boolean> {
  if (!parseRepo(repo) || !LOGIN.test(login)) return false;
  return run(["api", "-X", "PUT", `repos/${repo}/collaborators/${login}`, "-f", "permission=push"]).then(
    () => true,
    () => false,
  );
}

/** Accepts this machine's pending invitation to `repo`, if there is one; true when it did. */
export async function acceptInvite(repo: string, run = gh): Promise<boolean> {
  const invites = JSON.parse((await run(["api", "user/repository_invitations"]).catch(() => "")) || "[]") as { id: number; repository?: { full_name?: string } }[];
  const invite = invites.find((one) => one.repository?.full_name?.toLowerCase() === repo.toLowerCase());
  if (!invite) return false;
  return run(["api", "-X", "PATCH", `user/repository_invitations/${invite.id}`]).then(
    () => true,
    () => false,
  );
}

export interface Project {
  name: string;
  path: string;
}

/**
 * The folders agents may work in: every non-hidden folder directly inside the projects folder.
 * Discord users only ever name one from this list, never a path. When the projects folder is
 * itself a git repo (or there is none), that one folder is the only directory, so a repo's
 * `src` and `tests` never show up as directories.
 */
export class Projects {
  constructor(
    private readonly root: string | undefined,
    private readonly fallback: string = process.cwd(),
  ) {}

  /** The one directory, when there's a single repo rather than a folder of them. */
  get single(): string | undefined {
    if (!this.root) return this.fallback;
    return existsSync(join(this.root, ".git")) ? this.root : undefined;
  }

  /**
   * Git repos first, then other folders, each most recently changed first, so the likeliest are
   * named first even in a folder that holds more than repos.
   */
  list(): Project[] {
    const single = this.single;
    if (single || !this.root) return single ? [{ name: basename(single), path: single }] : [];
    let entries;
    try {
      entries = readdirSync(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => this.find(entry.name))
      .filter((project): project is Project & { changed: number } => project !== undefined)
      .map((project) => ({ ...project, repo: existsSync(join(project.path, ".git")) }))
      .sort((a, b) => Number(b.repo) - Number(a.repo) || b.changed - a.changed)
      .map(({ name, path }) => ({ name, path }));
  }

  /**
   * Makes a new, empty project folder inside the root, as a git repo since the agents work best in
   * one, with a first commit for their branches to start from. Returns why it can't, as a sentence,
   * when it can't.
   */
  create(name: string): Project | string {
    if (!this.root || this.single) return `This bot works in a single repo, so it can't make new directories. Run \`${agentdock("setup")}\` and pick the folder that holds your repos to allow that.`;
    if (!/^[\w][\w.-]{0,99}$/.test(name)) return "Use letters, numbers, `-`, `_` and `.` for the name, starting with a letter or number.";
    const path = join(this.root, name);
    if (existsSync(path)) return `There's already a \`${name}\` here; pick it from the list instead.`;
    mkdirSync(path);
    const git = (...args: string[]) => spawnSync("git", args, { cwd: path, stdio: "ignore" }).status === 0;
    git("init", "-q");
    // Marks it as made here, so `publish` may put it on GitHub.
    git("config", "agentdock.created", "true");
    const commit = ["commit", "--allow-empty", "-q", "-m", `Start ${name}`];
    // A machine whose git has no name and email set still gets its first commit.
    if (!git(...commit)) git("-c", "user.name=AgentDock", "-c", "user.email=agentdock@users.noreply.github.com", ...commit);
    return { name, path };
  }

  /**
   * Copies a GitHub repository into the root, named after it, using this machine's GitHub login
   * (`gh`, else `git`). This is how an agent on one machine gets a repo that's only on another.
   * Returns why it can't, as a sentence, when it can't.
   */
  async clone(spec: string, run: (command: string, args: string[]) => Promise<void> = runQuietly, accept = acceptInvite): Promise<Project | string> {
    if (!this.root || this.single) return `This bot works in a single repo, so it can't add directories. Run \`${agentdock("setup")}\` and pick the folder that holds your repos to allow that.`;
    const repo = parseRepo(spec);
    if (!repo) return "Give the repository as `owner/name` or its GitHub link.";
    const name = repo.split("/")[1]!;
    const path = join(this.root, name);
    if (existsSync(path)) return `There's already a \`${name}\` here; pick it from the list instead.`;
    const copy = () =>
      run("gh", ["repo", "clone", repo, path, "--", "-q"]).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        await run("git", ["clone", "-q", `https://github.com/${repo}.git`, path]);
      });
    try {
      // A swarm's lead invites a machine that couldn't see its new repo; the invite waits here.
      await copy().catch(async (error: unknown) => {
        if (!(await accept(repo))) throw error;
        rmSync(path, { recursive: true, force: true });
        await copy();
      });
    } catch (error) {
      rmSync(path, { recursive: true, force: true });
      return `Couldn't clone \`${repo}\`: ${failure(error)}. Check that this machine's GitHub login can see it (\`gh auth status\`).`;
    }
    return { name, path };
  }

  /**
   * Puts a directory `create` made onto GitHub as a private repo of this machine's login, so other
   * machines can get it. Its "owner/name"; why it couldn't; undefined for any other directory,
   * since someone's own code doesn't go online by itself.
   */
  async publish(name: string, run: (command: string, args: string[]) => Promise<void> = runQuietly): Promise<{ repo: string } | string | undefined> {
    const folder = this.get(name);
    if (!folder || spawnSync("git", ["config", "--get", "agentdock.created"], { cwd: folder.path, encoding: "utf8" }).stdout?.trim() !== "true") return undefined;
    try {
      await run("gh", ["repo", "create", name, "--private", "--source", folder.path, "--remote", "origin", "--push"]);
    } catch (error) {
      return `Couldn't put \`${name}\` on GitHub: ${(error as NodeJS.ErrnoException).code === "ENOENT" ? "this machine has no `gh`" : failure(error)}.`;
    }
    const repo = await githubRepo(folder.path);
    return repo ? { repo } : `Couldn't find \`${name}\` on GitHub after making it.`;
  }

  /** The project with this name, if it is still a folder inside the root. */
  get(name: string): Project | undefined {
    const found = this.find(name);
    return found && { name: found.name, path: found.path };
  }

  private find(name: string): (Project & { changed: number }) | undefined {
    const single = this.single;
    if (single) return name === basename(single) ? { name, path: single, changed: 0 } : undefined;
    if (!this.root || !name || name.startsWith(".") || name.includes("/") || name.includes(sep)) return undefined;
    // macOS apps and bundles are folders too, but never a place to work.
    if (BUNDLE.test(name)) return undefined;
    try {
      const path = join(this.root, name);
      const stats = statSync(path);
      if (!stats.isDirectory()) return undefined;
      // A symlink pointing outside the root would leave the fence.
      const root = realpathSync(this.root);
      if (!realpathSync(path).startsWith(root + sep)) return undefined;
      return { name, path, changed: stats.mtimeMs };
    } catch {
      return undefined;
    }
  }
}
