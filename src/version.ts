import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The commit this copy of AgentDock runs, short, so a bot on stale code is easy to spot. npx and
 * npm record it beside the package when installing from GitHub; a clone asks git.
 */
export function installedCommit(root = ROOT): string | undefined {
  try {
    const lock = JSON.parse(readFileSync(join(root, "..", ".package-lock.json"), "utf8")) as { packages?: Record<string, { resolved?: string }> };
    const sha = /#([0-9a-f]{7,40})$/.exec(lock.packages?.[`node_modules/${basename(root)}`]?.resolved ?? "")?.[1];
    if (sha) return sha.slice(0, 7);
  } catch {
    // Not installed by npm.
  }
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || undefined;
  } catch {
    return undefined;
  }
}

let cached: string | undefined;

/** "AgentDock 399649f", read once. */
export function versionLabel(): string {
  cached ??= `AgentDock ${installedCommit() ?? "(version unknown)"}`;
  return cached;
}
