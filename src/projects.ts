import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { parseRepo } from "./alerts.js";
import { basename, join, sep } from "node:path";
import { agentdock } from "./command.js";

const BUNDLE = /\.(?:app|bundle|framework|xcodeproj|xcworkspace)$/i;

/** Runs a command to completion without a terminal, so it can't stop to ask for a password. */
async function runQuietly(command: string, args: string[]): Promise<void> {
  await promisify(execFile)(command, args, { timeout: 10 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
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
   * one. Returns why it can't, as a sentence, when it can't.
   */
  create(name: string): Project | string {
    if (!this.root || this.single) return `This bot works in a single repo, so it can't make new directories. Run \`${agentdock("setup")}\` and pick the folder that holds your repos to allow that.`;
    if (!/^[\w][\w.-]{0,99}$/.test(name)) return "Use letters, numbers, `-`, `_` and `.` for the name, starting with a letter or number.";
    const path = join(this.root, name);
    if (existsSync(path)) return `There's already a \`${name}\` here; pick it from the list instead.`;
    mkdirSync(path);
    spawnSync("git", ["init", "-q"], { cwd: path, stdio: "ignore" });
    return { name, path };
  }

  /**
   * Copies a GitHub repository into the root, named after it, using this machine's GitHub login
   * (`gh`, else `git`). This is how an agent on one machine gets a repo that's only on another.
   * Returns why it can't, as a sentence, when it can't.
   */
  async clone(spec: string, run: (command: string, args: string[]) => Promise<void> = runQuietly): Promise<Project | string> {
    if (!this.root || this.single) return `This bot works in a single repo, so it can't add directories. Run \`${agentdock("setup")}\` and pick the folder that holds your repos to allow that.`;
    const repo = parseRepo(spec);
    if (!repo) return "Give the repository as `owner/name` or its GitHub link.";
    const name = repo.split("/")[1]!;
    const path = join(this.root, name);
    if (existsSync(path)) return `There's already a \`${name}\` here; pick it from the list instead.`;
    try {
      await run("gh", ["repo", "clone", repo, path, "--", "-q"]).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        await run("git", ["clone", "-q", `https://github.com/${repo}.git`, path]);
      });
    } catch (error) {
      rmSync(path, { recursive: true, force: true });
      const detail = (error as { stderr?: string }).stderr?.trim().split("\n").at(-1) ?? (error instanceof Error ? error.message : String(error));
      return `Couldn't clone \`${repo}\`: ${detail}. Check that this machine's GitHub login can see it (\`gh auth status\`).`;
    }
    return { name, path };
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
