import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCommand, runnable } from "./locate.js";

/**
 * The Claude Agent SDK, installed on demand rather than with AgentDock. The SDK lists a full
 * native Claude Code build (~330 MB) as an optional dependency, and npx always installs those.
 * People who use Claude already have Claude Code installed (they sign in with it), so AgentDock
 * installs only the SDK's own code, skipping that build, and points it at their `claude`.
 */
export const CLAUDE_SDK_VERSION = "0.3.323";
const PACKAGE = "@anthropic-ai/claude-agent-sdk";

export type ClaudeSdk = typeof import("@anthropic-ai/claude-agent-sdk");

function runtimeDir(home: string): string {
  return join(home, "runtime", `claude-agent-sdk-${CLAUDE_SDK_VERSION}`);
}

function entry(home: string): string {
  return join(runtimeDir(home), "node_modules", ...PACKAGE.split("/"), "sdk.mjs");
}

/** The `claude` to run: the path given, else wherever Claude Code is installed, else the Claude app's own copy. */
export function findClaude(override?: string, home = homedir(), path?: string): string | undefined {
  return resolveCommand(override, "claude", home, path) ?? (override ? undefined : findAppClaude(home));
}

/**
 * The Claude Code inside the Claude desktop app, on a Mac. The app keeps a folder per version,
 * marks a copy once it has checked it, and removes old ones, so look again rather than keep the path.
 */
function findAppClaude(home: string): string | undefined {
  const root = join(home, "Library", "Application Support", "Claude", "claude-code");
  const folders = (dir: string) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? [entry.name] : []));
  try {
    for (const version of folders(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
      for (const copy of folders(join(root, version))) {
        const command = join(root, version, copy, "claude.app", "Contents", "MacOS", "claude");
        if (existsSync(join(root, version, copy, ".verified")) && runnable(command)) return command;
      }
  } catch {
    // No desktop app here, or it's changing its copies right now.
  }
  return undefined;
}

/** What to type to sign in: someone with only the app has no `claude` command. */
export function claudeSignIn(executable: string, home = homedir()): string {
  return isAppClaude(executable) ? `run \`"${executable.replace(home, "$HOME")}" auth login\` in a terminal` : "run `claude` in a terminal and type /login";
}

export const isAppClaude = (executable: string) => executable.includes("/claude.app/");

export function claudeSdkInstalled(home: string): boolean {
  return existsSync(entry(home));
}

/** Installs the SDK's own code (about 60 MB with what it needs) into AgentDock's home. */
export async function installClaudeSdk(home: string, log: (message: string) => void): Promise<void> {
  if (claudeSdkInstalled(home)) return;
  const dir = runtimeDir(home);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), `${JSON.stringify({ private: true })}\n`);
  log(`Installing the Claude Agent SDK ${CLAUDE_SDK_VERSION} (one time, about 60 MB; it uses your own Claude Code)…`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "--omit=optional", "--no-audit", "--no-fund", "--no-package-lock", "--loglevel=error", `${PACKAGE}@${CLAUDE_SDK_VERSION}`];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(npm, args, { cwd: dir, stdio: ["ignore", "ignore", "pipe"], shell: process.platform === "win32" });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`npm couldn't install the Claude Agent SDK: ${errors.trim() || `exit code ${code}`}`))));
  });
  if (!claudeSdkInstalled(home)) throw new Error("The Claude Agent SDK didn't install where expected.");
}

/**
 * Loads the SDK: from this checkout when it's there (development), else from AgentDock's home,
 * installing it there first if needed.
 */
export async function loadClaudeSdk(home: string, log: (message: string) => void = console.log): Promise<ClaudeSdk> {
  try {
    return await import(PACKAGE);
  } catch {
    // Not part of the npx install; it lives in AgentDock's home.
  }
  await installClaudeSdk(home, log);
  return (await import(pathToFileURL(entry(home)).href)) as ClaudeSdk;
}

