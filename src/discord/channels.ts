import { ChannelType, PermissionFlagsBits, RESTJSONErrorCodes, type Client, type Guild, type TextChannel } from "discord.js";

/**
 * The channels every AgentDock bot in a server shares, found by name so that one person's bot
 * and the next agree without talking to each other: #tasks for task threads, #alerts for pull
 * request alerts. Each is created by whichever bot gets there first, if it may create channels.
 */
export const SHARED_CHANNELS = {
  tasks: { topic: "Task threads for everyone's AgentDock agents.", without: "Tasks open as threads on the message that asks instead." },
  alerts: { topic: "GitHub alerts (pull requests, issues, commits) from AgentDock bots.", without: "/alerts connect can still post to any channel you pick." },
} as const;
export type SharedChannel = keyof typeof SHARED_CHANNELS;

type Channels = Pick<Guild, "channels">;

/** The server's #name text channel; the oldest when several share the name, so every bot picks the same one. */
export function sharedChannel(guild: Channels, name: SharedChannel): TextChannel | undefined {
  return [...guild.channels.cache.values()]
    .filter((channel): channel is TextChannel => channel.type === ChannelType.GuildText && channel.name === name)
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))[0];
}

/** Whether Discord says this channel or thread no longer exists; any other failure doesn't count. */
export async function channelDeleted(client: Pick<Client, "channels">, channelId: string): Promise<boolean> {
  try {
    return !(await client.channels.fetch(channelId));
  } catch (error) {
    return (error as { code?: unknown }).code === RESTJSONErrorCodes.UnknownChannel;
  }
}

/**
 * The category a new shared channel goes in, so it sits with the server's other text channels
 * rather than above them: beside the other shared channel, else beside the server's system
 * channel (usually #general), else in one called "Text Channels".
 */
function homeCategory(guild: Pick<Guild, "channels" | "systemChannel">, name: SharedChannel): string | undefined {
  const other = (Object.keys(SHARED_CHANNELS) as SharedChannel[]).find((shared) => shared !== name);
  return (
    (other && sharedChannel(guild, other)?.parentId) ||
    guild.systemChannel?.parentId ||
    [...guild.channels.cache.values()].find((channel) => channel.type === ChannelType.GuildCategory && channel.name.toLowerCase() === "text channels")?.id
  );
}

export interface EnsureOptions {
  wait(ms: number): Promise<void>;
  /** Up to how long to wait before creating, so bots joining together rarely both create. */
  jitterMs: number;
  /** How long to wait after creating before checking whether another bot created one too. */
  settleMs: number;
}

const DEFAULTS: EnsureOptions = { wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), jitterMs: 3_000, settleMs: 3_000 };

/**
 * Makes sure the server has #tasks and #alerts, reusing ones that exist. Safe to run on every
 * start and join. Returns, for the owner, what's missing and couldn't be made.
 */
export async function ensureSharedChannels(guild: Guild, options: EnsureOptions = DEFAULTS): Promise<string[]> {
  const problems: string[] = [];
  for (const name of Object.keys(SHARED_CHANNELS) as SharedChannel[]) {
    const problem = await ensureOne(guild, name, options);
    if (problem) problems.push(problem);
  }
  return problems;
}

async function ensureOne(guild: Guild, name: SharedChannel, { wait, jitterMs, settleMs }: EnsureOptions): Promise<string | undefined> {
  if (sharedChannel(guild, name)) return undefined;
  const without = SHARED_CHANNELS[name].without;
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels))
    return `There's no #${name} channel, and I can't create one without the Manage Channels permission. ${without} A server admin can create #${name}, or give me Manage Channels and restart me.`;
  // Another AgentDock bot may be joining at the same moment: wait a random beat, then look again.
  await wait(Math.random() * jitterMs);
  await guild.channels.fetch().catch(() => {});
  if (sharedChannel(guild, name)) return undefined;
  let created: TextChannel;
  try {
    created = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      topic: SHARED_CHANNELS[name].topic,
      parent: homeCategory(guild, name),
      reason: "Shared channel for AgentDock bots",
    });
  } catch (error) {
    return `Couldn't create #${name}: ${error instanceof Error ? error.message : String(error)}. ${without}`;
  }
  // If another bot created one too, the older one stays; this bot removes its own copy, but only
  // while nothing has been posted in it.
  await wait(settleMs);
  await guild.channels.fetch().catch(() => {});
  const kept = sharedChannel(guild, name);
  if (kept && kept.id !== created.id) {
    const posted = await created.messages.fetch({ limit: 1 }).catch(() => undefined);
    if (posted?.size === 0) await created.delete("Another AgentDock bot created this channel at the same time").catch(() => {});
  }
  return undefined;
}
