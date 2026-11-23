import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { keepOutOfGit } from "./files.js";
import { maskSecrets } from "./secrets.js";

export type LogFields = Record<string, string | number | boolean | null | undefined | string[]>;
/** Records one event; never throws, so logging can't break a turn. */
export type Log = (event: string, fields?: LogFields) => void;

/**
 * What happened and why, one JSON line per event: what started each turn, who handed it over,
 * how long it waited and how it ended. Each day's events go in `dir`. A thread's also go in
 * `.agentdock/log/<thread>.jsonl` in its working directory, where its agents can read them to
 * review how they worked together. Names, counts and timings only, never what anyone wrote.
 */
export function eventLog(dir: string, threadFolder: (threadId: string) => string | undefined, now = () => new Date()): Log {
  return (event, fields = {}) => {
    const at = now();
    const line = `${maskSecrets(JSON.stringify({ at: at.toISOString(), event, ...fields }))}\n`;
    append(join(dir, `${at.toISOString().slice(0, 10)}.jsonl`), line);
    const thread = typeof fields.thread === "string" ? fields.thread : undefined;
    const folder = thread ? safely(() => threadFolder(thread)) : undefined;
    if (!folder) return;
    safely(() => keepOutOfGit(folder));
    append(threadLogPath(folder, thread!), line);
  };
}

/** Where a thread's events are kept in its working directory. */
export function threadLogPath(folder: string, threadId: string): string {
  return join(folder, ".agentdock", "log", `${threadId}.jsonl`);
}

function append(file: string, line: string) {
  safely(() => {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line);
  });
}

function safely<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch {
    return undefined;
  }
}
