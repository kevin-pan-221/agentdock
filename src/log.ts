import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskSecrets } from "./secrets.js";

export type LogFields = Record<string, string | number | boolean | null | undefined | string[]>;
/** Records one event; never throws, so logging can't break a turn. */
export type Log = (event: string, fields?: LogFields) => void;

/**
 * What happened and why, for the bot's owner: one JSON line per event (what started each turn,
 * who handed it over, how long it waited and how it ended), a file per day in `dir`. Names,
 * counts and timings only, never what anyone wrote.
 */
export function eventLog(dir: string, now = () => new Date()): Log {
  return (event, fields = {}) => {
    const at = now();
    const file = join(dir, `${at.toISOString().slice(0, 10)}.jsonl`);
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${maskSecrets(JSON.stringify({ at: at.toISOString(), event, ...fields }))}\n`);
    } catch {
      // A full disk or a missing folder must not stop the agents.
    }
  };
}
