import type { Guild } from "discord.js";
import { isAliasName } from "./aliases.js";

export interface Mentionable {
  name: string;
  mention: string;
}

/** Discord usernames: lowercase letters, digits, "_" and "."; display names that are one word; agents' @names like "amy-codex". */
const NAME = /(?:^|[^\w<@])@([A-Za-z0-9_.-]{2,100})/g;
const NEVER = new Set(["everyone", "here"]);

/**
 * Agents sometimes copy Discord's raw syntax with a name where the ID goes ("<@bubby>"), which
 * Discord can't resolve; read it as "@bubby".
 */
export function plainMentions(text: string): string {
  return text.replace(/<@!?([A-Za-z_.][\w.]{0,31})>/g, "@$1");
}

/**
 * Turns the @names an agent writes into members it can mention. Agents and the people in the
 * conversation are known up front; any other name is looked up in the server as it appears,
 * so the reply shows a real mention by the time it finishes.
 */
export class MemberNames {
  readonly list: Mentionable[];
  private readonly tried = new Set<string>();
  private readonly pending: Promise<void>[] = [];

  constructor(
    private readonly guild: Pick<Guild, "members" | "roles">,
    known: Mentionable[],
  ) {
    this.list = [...known];
  }

  /** Starts looking up any new @names in the text; cheap to call on every update. */
  scan(text: string) {
    for (const match of plainMentions(text).matchAll(NAME)) {
      const name = match[1]!.replace(/[.-]+$/, "");
      const key = name.toLowerCase();
      if (NEVER.has(key) || this.tried.has(key) || this.list.some((known) => known.name.toLowerCase() === key)) continue;
      this.tried.add(key);
      this.pending.push(this.lookUp(name));
    }
  }

  /** Waits for lookups already started, so the finished reply has every mention it can. */
  async settle() {
    await Promise.all(this.pending);
  }

  private async lookUp(name: string) {
    // Someone's agent by its @name ("@amy-codex"): a role nobody holds, standing for that agent.
    if (isAliasName(name)) {
      const role = this.guild.roles.cache.find((candidate) => candidate.mentionable && !candidate.managed && candidate.name.toLowerCase() === name.toLowerCase());
      if (role) return void this.list.push({ name, mention: `<@&${role.id}>` });
    }
    try {
      const found = [...(await this.guild.members.search({ query: name, limit: 10 })).values()];
      // Usernames often carry punctuation ("_bubby."), so compare letters and digits only; when
      // Discord's own search finds exactly one person, that's who was meant.
      const wanted = plain(name);
      const member =
        found.find((candidate) => [candidate.user.username, candidate.user.globalName, candidate.displayName].some((label) => label && plain(label) === wanted)) ??
        (found.length === 1 ? found[0] : undefined);
      // Bots count too: mentioning someone else's agent bot is how work is handed to it.
      if (member) this.list.push({ name, mention: `<@${member.id}>` });
    } catch {
      // Not found, or Discord said no: the name stays plain text.
    }
  }
}

function plain(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}
