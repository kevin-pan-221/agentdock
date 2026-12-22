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

const seconds = (ms: unknown) => (typeof ms === "number" ? (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`) : "?");

/** One line for the terminal running the bot, or nothing for events not worth a line there. */
export function terminalLine(event: string, fields: LogFields): string | undefined {
  const who = fields.agent ?? fields.from;
  switch (event) {
    case "turn start": {
      const because = fields.because === "a person" ? "" : `, from ${fields.from ?? fields.because}`;
      return `▶ ${fields.agent} starts in ${fields.directory}${because}${fields.inARow ? ` (hand-off ${fields.inARow} in a row)` : ""}`;
    }
    case "step":
      return `  ${fields.agent}: ${fields.step}`;
    case "turn end":
      return `■ ${fields.agent} ${fields.outcome} after ${seconds(fields.ms)}, ${fields.steps} step${fields.steps === 1 ? "" : "s"}${fields.firstWordsMs === null ? ", no reply" : ""}${fields.error ? `: ${fields.error}` : ""}`;
    case "queued":
      return `  ${fields.agent} is busy; a message from ${fields.from} waits (${fields.waiting} waiting)`;
    case "approval":
      return `  ${fields.agent}: ${fields.kind} ${fields.decision === "allow" || fields.decision === "always" ? "approved" : "denied"} after ${seconds(fields.waitedMs)}`;
    case "handoff":
      return `  ${fields.from} hands to ${fields.to}`;
    case "directory wait":
      return typeof fields.waitedMs === "number" && fields.waitedMs >= 1000 ? `  ${fields.agent} waited ${seconds(fields.waitedMs)} for ${fields.for} to finish in ${fields.directory}` : undefined;
    case "directory":
      return fields.how === "asked" ? `  asked which directory, for ${fields.agents}` : `  directory ${fields.directory} (${fields.how})`;
    case "stop":
      return `  ${who ?? "an agent"} ${fields.stopped ? "stopped" : "had nothing to stop"}`;
    case "restart":
      return `  ${fields.agent} starts over: ${fields.reason}`;
    case "check-in":
      return `  ${fields.helper} ${{ silent: "never answered", stuck: "has gone quiet", missed: "reported during a restart" }[String(fields.state)] ?? "finished without reporting"} after ${seconds(fields.waitedMs)}; telling ${fields.agent}`;
    case "error":
      return `✖ ${fields.where ?? "error"}: ${fields.error}`;
    default:
      return undefined;
  }
}

/**
 * The owner's view while the bot runs: the day's file, plus a line in the terminal for each
 * turn, step, wait and approval. Steps go only to the terminal; the file keeps one line per event.
 */
export function ownerLog(dir: string, write: (line: string) => void = (line) => console.log(line), now = () => new Date()): Log {
  const file = eventLog(dir, now);
  // An agent often reports the same kind of step many times in a row; one line says it.
  const lastStep = new Map<string, unknown>();
  return (event, fields = {}) => {
    if (event !== "step") file(event, fields);
    const key = `${fields.thread}:${fields.agent}`;
    if (event === "step" && lastStep.get(key) === fields.step) return;
    if (event === "step") lastStep.set(key, fields.step);
    if (event === "turn end") lastStep.delete(key);
    const line = terminalLine(event, fields);
    if (!line) return;
    try {
      write(maskSecrets(`${now().toTimeString().slice(0, 8)} ${line}`));
    } catch {
      // A closed terminal must not stop the agents.
    }
  };
}
