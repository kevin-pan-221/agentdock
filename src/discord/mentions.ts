import type { Message } from "discord.js";
import { isAliasName } from "./aliases.js";

/** A user, role or channel mention as Discord writes it in a message. */
const TOKEN = /<@!?\d+>|<@&\d+>|<#\d+>/g;
/** What may sit between the mentions that open a message: "@a @b", "@a, @b:", "@a and @b". */
const BETWEEN = /^[\s,:;]+/;
const JOINER = /^(?:and|&)\s+/i;

function normal(token: string): string {
  return token.replace("<@!", "<@");
}

/** The mentions a message opens with, before its first word: who it's addressed to. */
export function leadingMentions(content: string): string[] {
  const found: string[] = [];
  let rest = content;
  for (;;) {
    const gap = BETWEEN.exec(rest) ?? (found.length ? JOINER.exec(rest) : null);
    if (gap) {
      rest = rest.slice(gap[0].length);
      continue;
    }
    const token = /^(?:<@!?\d+>|<@&\d+>)/.exec(rest);
    if (!token) return found;
    found.push(normal(token[0]));
    rest = rest.slice(token[0].length);
  }
}

/**
 * A request as an agent should read it. The agents it's addressed to come off its start (and
 * end, for "review this @kpan-codex"); every other mention becomes a name the agent can read
 * and write back, "@bubby" or "@kpan-antigravity", instead of "<@2986…>" or nothing at all.
 */
export function readableRequest(content: string, addressed: Set<string>, name: (token: string) => string | undefined): string {
  let text = content;
  // Strip the addressed agents from the start, keeping anyone else named there.
  let stripped = false;
  for (;;) {
    const gap = BETWEEN.exec(text) ?? (stripped ? JOINER.exec(text) : null);
    const token = gap ? undefined : /^(?:<@!?\d+>|<@&\d+>)/.exec(text);
    if (gap) text = text.slice(gap[0].length);
    else if (token && addressed.has(normal(token[0]))) {
      text = text.slice(token[0].length);
      stripped = true;
    } else break;
  }
  for (;;) {
    const token = /(?:<@!?\d+>|<@&\d+>)[\s.!]*$/.exec(text);
    const raw = token?.[0].match(/^<[^>]+>/)?.[0];
    if (!token || !raw || !addressed.has(normal(raw))) break;
    text = text.slice(0, token.index).trimEnd();
  }
  return text.replace(TOKEN, (token) => name(normal(token)) ?? token).trim();
}

/** The note a bot posts in #tasks to open a thread for a request made somewhere else. */
export function taskNote(userId: string, url: string, text: string): string {
  return `<@${userId}> asked in ${url}:\n${text}`.slice(0, 2000);
}

/** Who a #tasks note says asked, and the message it links to, for checking that it's true. */
export function readTaskNote(content: string): { userId: string; channelId: string; messageId: string } | undefined {
  const match = /^<@!?(\d+)> asked in https:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/\d+\/(\d+)\/(\d+):/.exec(content);
  return match ? { userId: match[1]!, channelId: match[2]!, messageId: match[3]! } : undefined;
}

/** Whether a person's message speaks to an agent: it mentions a bot or an agent's @name, or replies to a bot. */
export function addressesAgent(message: Pick<Message, "mentions">): boolean {
  const { users, roles, repliedUser } = message.mentions;
  return users.some((user) => user.bot) || roles.some((role) => Boolean(role.tags?.botId) || isAliasName(role.name)) || Boolean(repliedUser?.bot);
}

/**
 * For a request that @mentions several agents, each of which starts on it: who else was asked,
 * and who leads (the first named), so they divide the work rather than all doing it. `team` are
 * the agents' mentions in order, `own` this agent's.
 */
export function teamNote(team: string[], own: Set<string>, name: (token: string) => string | undefined): string {
  const others = team.filter((token) => !own.has(token)).map((token) => name(token) ?? "another agent");
  if (team.length < 2 || !others.length) return "";
  const lead = team[0]!;
  return own.has(lead)
    ? `\n\n(Also asked: ${others.join(", ")}. You were named first, so you lead: bring them in with a brief when you need them, and don't redo their work.)`
    : `\n\n(Also asked: ${others.join(", ")}. ${name(lead) ?? "The first agent named"} was named first and leads: coordinate with it by mentioning it, and don't redo its work.)`;
}
