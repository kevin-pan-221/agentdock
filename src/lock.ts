import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Makes sure only one copy of the bot runs per data folder. Two copies would both answer every
 * slash command and button, and Discord rejects whichever answers second.
 */
export function acquireLock(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "bot.pid");
  const holder = Number.parseInt(readText(file), 10);
  if (holder && holder !== process.pid && isRunning(holder))
    throw new Error(`Another copy of the bot is already running (process ${holder}). Stop it first, then start again.`);
  writeFileSync(file, String(process.pid));
  return () => {
    if (readText(file) === String(process.pid)) rmSync(file, { force: true });
  };
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else, which still counts as running.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
