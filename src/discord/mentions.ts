import type { Message } from "discord.js";
import { aliasBot, isAliasName, type Aliases } from "./aliases.js";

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
 * end, for "review this @nova-codex"); every other mention becomes a name the agent can read
 * and write back, "@robin" or "@nova-antigravity", instead of "<@3141…>" or nothing at all.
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

/** What a message that's only files asks for, since a request needs words to go with them; empty without files. */
export function filesOnly(message: Pick<Message, "attachments">): string {
  const names = [...(message.attachments?.values() ?? [])].map((file) => file.name);
  return names.length ? `See ${names.join(", ")}, attached: that's my whole message.` : "";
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
 * Which agents a message addresses: every agent @mentioned, in order, so the first named leads
 * ("@nova-codex work with @robin-antigravity" starts both). `mine` are the ones that are the bot
 * `me`'s; `bots` (lowest ID first) are the bots behind them, one of which opens a shared thread.
 * `opened` says the message starts with a mention, so a Discord reply isn't read as one to us.
 */
export function addressedIn(message: Message, me: string, aliases: Pick<Aliases, "agentFor">): { tokens: string[]; mine: string[]; bots: string[]; opened: boolean } {
  const botOf = (token: string): string | undefined => {
    const userId = /^<@(\d+)>$/.exec(token)?.[1];
    if (userId) return message.mentions.users.get(userId)?.bot ? userId : undefined;
    const role = message.mentions.roles.get(/^<@&(\d+)>$/.exec(token)?.[1] ?? "");
    if (!role) return undefined;
    return role.tags?.botId ?? (aliases.agentFor(role.guild.id, role.id) ? me : aliasBot(role.guild, role));
  };
  // Every agent @mentioned starts on it, wherever in the message; the first named leads.
  const tokens = [...new Set([...message.content.matchAll(/<@!?\d+>|<@&\d+>/g)].map((match) => normal(match[0])))].filter((token) => botOf(token));
  const bots = [...new Set(tokens.map((token) => botOf(token)!))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  return { tokens, mine: tokens.filter((token) => botOf(token) === me), bots, opened: leadingMentions(message.content).some((token) => botOf(token)) };
}

/**
 * For the lead of a request that @mentions several agents (the first named): the others joined
 * and wait for it to hand them their parts. `team` are the agents' mentions in order, `own` the
 * lead's. Empty for anyone but the lead, since helpers start from the lead's brief instead.
 */
export function teamNote(team: string[], own: Set<string>, name: (token: string) => string | undefined): string {
  const others = team.filter((token) => !own.has(token)).map((token) => name(token) ?? "another agent");
  if (!others.length || !own.has(team[0]!)) return "";
  if (others.length === 1)
    return `\n\n(Also asked: ${others[0]}. You two work as equals, with no supervisor. It waits for your opening, so start your reply by mentioning it with a distinct part (what to do, why, what's known or tried, what to send back), sized to the job, then do yours; sort out questions with each other directly. If the work doesn't split into independent parts, do it yourself and give it a review or check instead. Everyone's work lands on the thread's shared branch, so count a part done once its report names a commit there and a passing check, and finish with one summary for the person. Ask for the same work twice only to verify it.)`;
  return `\n\n(Also asked: ${others.join(", ")}. You lead, and they wait for you: start your reply by mentioning each with a distinct part (what to do, why, what's known or tried, what to send back), sized to the job: for a project, a whole area each, after a short note of shared decisions. Then do your own share, kept small on a project so you stay free to lead. If the work doesn't split into independent parts, do it yourself and give them a review or check instead. You own the result: everyone's work lands on the thread's shared branch, so count a part done once its report names a commit there and a passing check, and finish with one summary for the person. Ask for the same work twice only to verify it.)`;
}

/** A thread's name from its request: the first line, without the mentions it opens with. */
export function threadTitle(text: string, fallback: string): string {
  const line = (text.split("\n")[0] ?? "").replace(TOKEN, " ").replace(/^(?:\s*@[\w.-]+[\s,:]*)+/, "").replace(/\s+/g, " ").trim();
  const title = line || fallback;
  return title.length > 90 ? `${title.slice(0, 89)}…` : title;
}
