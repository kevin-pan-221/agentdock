import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseRepo } from "./alerts.js";

/** What a turn changed in its directory, committed or not. */
export interface Changes {
  files: number;
  added: number;
  removed: number;
  branch?: string;
  /** Where the work is: only in the folder, in a commit on this machine, or on GitHub (with a link to its branch). */
  state: "not committed" | "not pushed" | "pushed";
  url?: string;
}

/** The GitHub repository a folder's origin is, "owner/name"; a login written into the remote's address stays out of it. */
export async function githubRepo(folder: string): Promise<string | undefined> {
  const { stdout } = await promisify(execFile)("git", ["-C", folder, "remote", "get-url", "origin"], { timeout: 5_000 }).catch(() => ({ stdout: "" }));
  return parseRepo(stdout.trim().replace(/^(https:\/\/)[^/]*@/, "$1"));
}

/**
 * Notes how a git repository's files stand, and returns what tells the changes since; undefined
 * where that can't be told. Snapshots go through an index and object store of their own in a
 * temporary folder, so the repository, what's staged in it and its size stay as they are.
 */
export async function trackChanges(folder: string): Promise<(() => Promise<Changes | undefined>) | undefined> {
  if (!existsSync(join(folder, ".git"))) return undefined;
  const temp = mkdtempSync(join(tmpdir(), "agentdock-changes-"));
  const forget = () => rmSync(temp, { recursive: true, force: true });
  // git's counts come in the machine's language otherwise.
  let env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  const git = async (...args: string[]) =>
    (await promisify(execFile)("git", ["-C", folder, ...args], { env, timeout: 5_000, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
  const maybe = (...args: string[]) => git(...args).catch(() => "");
  try {
    const [objects, index] = (await git("rev-parse", "--path-format=absolute", "--git-path", "objects", "--git-path", "index")).split("\n") as [string, string];
    mkdirSync(join(temp, "objects"));
    env = { ...env, GIT_OBJECT_DIRECTORY: join(temp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects, GIT_INDEX_FILE: join(temp, "index"), GIT_OPTIONAL_LOCKS: "0" };
    const snapshot = async () => {
      // Starting from the real index, only files that differ from it are read.
      if (existsSync(index)) copyFileSync(index, join(temp, "index"));
      await git("add", "-A");
      return git("write-tree");
    };
    const head = await maybe("rev-parse", "-q", "--verify", "HEAD");
    const before = await snapshot();
    const since = Math.floor(Date.now() / 1000) - 1;

    return async () => {
      try {
        const now = await maybe("rev-parse", "-q", "--verify", "HEAD");
        const after = await snapshot();
        // Commits from before the turn that it pulled, merged or switched to aren't its changes.
        // shortcut: only the newest is left out, so merging two older branches counts one of them; compare each tip if that misleads.
        let from = before;
        const older = now && now !== head ? await maybe("rev-list", "-1", `--before=${since}`, now) : "";
        if (older && head && !(await git("merge-base", "--is-ancestor", older, head).then(() => true, () => false))) {
          if ((await git("rev-parse", `${head}^{tree}`)) !== before) return undefined;
          from = older;
        }
        const stat = await git("diff", "--shortstat", from, after);
        const count = (what: RegExp) => Number(what.exec(stat)?.[1] ?? 0);
        const files = count(/(\d+) files? changed/);
        if (!files) return undefined;
        const changes = { files, added: count(/(\d+) insertion/), removed: count(/(\d+) deletion/) };
        const current = await maybe("branch", "--show-current");
        const where = (state: Changes["state"], branch = current) => ({ ...changes, ...(branch ? { branch } : {}), state });

        const names = async (a: string) => (await git("diff", "--name-only", "--no-renames", "-z", a, after)).split("\0").filter(Boolean);
        const loose = new Set(now ? await names(now) : undefined);
        if (!now || (loose.size && (await names(from)).some((name) => loose.has(name)))) return where("not committed");
        // Work often goes to a branch of another name, like the thread's shared one.
        const remote = (await git("for-each-ref", "--contains", now, "--format=%(refname:lstrip=3)", "refs/remotes/origin")).split("\n").filter((name) => name && name !== "HEAD");
        const branch = remote.includes(current) ? current : remote[0];
        if (!branch) return where("not pushed");
        const repo = await githubRepo(folder);
        return { ...where("pushed", branch), ...(repo ? { url: `https://github.com/${repo}/tree/${branch.split("/").map(encodeURIComponent).join("/")}` } : {}) };
      } catch {
        return undefined;
      } finally {
        forget();
      }
    };
  } catch {
    forget();
    return undefined;
  }
}
