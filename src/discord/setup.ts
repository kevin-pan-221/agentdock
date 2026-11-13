import {
  ChannelType,
  ForumChannel,
  PermissionFlagsBits,
  TextChannel,
  type Guild,
  type Role,
} from "discord.js";
import type { Store } from "../store.js";

export const ROLE_NAME = "AgentDock User";
/** What the first version called the role. */
const OLD_ROLE_NAME = "Agent Users";
export const STATUS_TAGS = ["New", "Working", "Needs you", "Done", "Stopped", "Failed"] as const;
export type StatusTag = (typeof STATUS_TAGS)[number];
export const AGENT_TAGS = ["Claude Code", "Codex"] as const;

export type TasksChannel = ForumChannel | TextChannel;

export interface GuildSetup {
  tasks: TasksChannel;
  alerts: TextChannel;
  role: Role;
}

/** The permissions the bot needs; missing ones are named when setup fails. */
export const REQUIRED_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.ReadMessageHistory,
];

/**
 * Creates the #tasks channel (a forum, or a text channel with threads where forums aren't
 * available), #alerts, and the AgentDock User role, reusing any that already exist.
 */
export async function ensureSetup(guild: Guild, store: Store): Promise<GuildSetup> {
  const me = await guild.members.fetchMe();
  const missing = REQUIRED_PERMISSIONS.filter((permission) => !me.permissions.has(permission));
  if (missing.length) {
    const names = new PermissionsList(missing).names();
    throw new Error(`The bot is missing these server permissions: ${names}. Re-invite it with them.`);
  }

  const role = await findOrCreate(store, "roleId", async () => {
    const existing = guild.roles.cache.find((candidate) => candidate.name === ROLE_NAME);
    return existing ?? guild.roles.create({ name: ROLE_NAME, mentionable: false, reason: "Agent Discord setup" });
  }, (id) => guild.roles.fetch(id));
  if (role.name === OLD_ROLE_NAME) await role.setName(ROLE_NAME, "Renamed for AgentDock").catch(() => {});

  const tasks = await findOrCreate<TasksChannel>(store, "tasksChannelId", async () => {
    const existing = guild.channels.cache.find(
      (channel): channel is TasksChannel =>
        channel.name === "tasks" && (channel.type === ChannelType.GuildForum || channel.type === ChannelType.GuildText),
    );
    if (existing) return existing;
    try {
      return await guild.channels.create({
        name: "tasks",
        type: ChannelType.GuildForum,
        topic: "One post per task. Open one with /task, then ping an agent such as @someone's Codex.",
        availableTags: [...AGENT_TAGS, ...STATUS_TAGS].map((name) => ({ name })),
        reason: "Agent Discord setup",
      });
    } catch {
      // Servers without forum support get a text channel; each task becomes a thread.
      return guild.channels.create({
        name: "tasks",
        type: ChannelType.GuildText,
        topic: "Each task is a thread. Open one with /task, then ping an agent.",
        reason: "Agent Discord setup",
      });
    }
  }, async (id) => {
    const channel = await guild.channels.fetch(id);
    return channel instanceof ForumChannel || channel instanceof TextChannel ? channel : null;
  });

  if (tasks instanceof ForumChannel) {
    const names = new Set(tasks.availableTags.map((tag) => tag.name));
    const missingTags = [...AGENT_TAGS, ...STATUS_TAGS].filter((name) => !names.has(name));
    if (missingTags.length)
      await tasks.setAvailableTags([...tasks.availableTags, ...missingTags.map((name) => ({ name }))]);
  }

  const alerts = await findOrCreate(store, "alertsChannelId", async () => {
    const existing = guild.channels.cache.find(
      (channel): channel is TextChannel => channel.name === "alerts" && channel.type === ChannelType.GuildText,
    );
    return (
      existing ??
      guild.channels.create({
        name: "alerts",
        type: ChannelType.GuildText,
        topic: "Pull request activity from connected GitHub repositories.",
        reason: "Agent Discord setup",
      })
    );
  }, async (id) => {
    const channel = await guild.channels.fetch(id);
    return channel instanceof TextChannel ? channel : null;
  });

  return { tasks, alerts, role };
}

async function findOrCreate<T extends { id: string }>(
  store: Store,
  key: string,
  create: () => Promise<T>,
  fetch: (id: string) => Promise<T | null>,
): Promise<T> {
  const saved = store.setting(key);
  if (saved) {
    const found = await fetch(saved).catch(() => null);
    if (found) return found;
  }
  const made = await create();
  store.setSetting(key, made.id);
  return made;
}

class PermissionsList {
  constructor(private readonly flags: bigint[]) {}
  names(): string {
    return this.flags
      .map((flag) => Object.entries(PermissionFlagsBits).find(([, value]) => value === flag)?.[0] ?? String(flag))
      .map((name) => name.replace(/([a-z])([A-Z])/g, "$1 $2"))
      .join(", ");
  }
}
