/**
 * A thread with this many agents gets a supervisor, the first agent tagged in it, and a shared
 * note that only the supervisor writes. Two agents just work together.
 */
export const SUPERVISED_FROM = 3;

/** A thread's shared note: one Discord message every bot in the thread reads and its supervisor's bot edits. */
export interface SharedNote {
  /** The agents' @names, without the @: the supervisor, then everyone under it. */
  team: string[];
  body: string;
}

const HEADER = "📋 **Shared note**";
const LIMIT = 1900;
export const EMPTY_NOTE = "Nothing recorded yet.";

/** The note as posted: who supervises whom as a tree, then what the supervisor wrote. */
export function noteContent({ team, body }: SharedNote, now = Date.now()): string {
  const [supervisor, ...others] = team;
  const top = [
    `${HEADER} · updated <t:${Math.floor(now / 1000)}:R>`,
    `👑 **@${supervisor}** · supervisor`,
    ...others.map((name, index) => `${index === others.length - 1 ? "└" : "├"} @${name}`),
    "",
  ].join("\n");
  const foot = "\n-# Only the supervisor edits this. To change who that is, tag an agent with `take over`.";
  const room = LIMIT - top.length - foot.length;
  return `${top}${body.length > room ? `${body.slice(0, room - 1)}…` : body}${foot}`;
}

export function readNote(content: string): SharedNote | undefined {
  if (!content.startsWith(`${HEADER} · `)) return undefined;
  const lines = content.split("\n");
  const supervisor = /^👑 \*\*@(.+)\*\* · supervisor$/.exec(lines[1] ?? "")?.[1];
  if (!supervisor) return undefined;
  const team = [supervisor];
  let at = 2;
  for (let name; (name = /^[├└] @(.+)$/.exec(lines[at] ?? "")?.[1]); at++) team.push(name);
  return { team, body: lines.slice(at, -1).join("\n").trim() };
}

/** An agent tagged in a thread. `unnamed`: its bot was tagged, not one of that bot's agents, whose names are `botAgents`. */
export interface Tagged {
  name: string;
  bot: string;
  botAgents: string[];
  unnamed: boolean;
}

/**
 * The team with everyone tagged in a message added, in order. Each of a bot's agents counts on its
 * own. A bot tagged without saying which agent counts only until one of its agents is named, so
 * "@kpan-agents" and then "@kpan-codex" are one.
 */
export function joinTeam(team: string[], tagged: Tagged[]): string[] {
  const joined = [...team];
  for (const { name, bot, botAgents, unnamed } of tagged) {
    if (joined.includes(name) || (unnamed && botAgents.some((agent) => joined.includes(agent)))) continue;
    const stood = joined.indexOf(bot);
    if (stood >= 0) joined[stood] = name;
    else joined.push(name);
  }
  return joined;
}

const OPEN = "[note]\n";
const CLOSE = "[/note]";

/** Takes "[note] … [/note]" out of a reply as it streams, so the note is updated instead of posted as talk. */
export class NoteTap {
  private held = "";
  private inside = false;

  constructor(private readonly onNote: (body: string) => void) {}

  /** The part of `delta` (and what was held back before it) to show. */
  push(delta: string): string {
    this.held += delta;
    let shown = "";
    for (;;) {
      const tag = this.inside ? CLOSE : OPEN;
      const at = this.held.indexOf(tag);
      if (at < 0) break;
      if (this.inside) this.onNote(this.held.slice(0, at).trim());
      else shown += this.held.slice(0, at);
      this.held = this.held.slice(at + tag.length);
      this.inside = !this.inside;
    }
    if (this.inside) return shown;
    // What could be the start of a tag waits for the rest of it.
    let keep = Math.min(OPEN.length - 1, this.held.length);
    while (!OPEN.startsWith(this.held.slice(this.held.length - keep))) keep--;
    shown += this.held.slice(0, this.held.length - keep);
    this.held = this.held.slice(this.held.length - keep);
    return shown;
  }

  /** What's still held when the reply ends: a note that was never closed is shown rather than lost. */
  end(): string {
    const rest = this.inside ? `${OPEN}${this.held}` : this.held;
    this.held = "";
    this.inside = false;
    return rest;
  }
}
