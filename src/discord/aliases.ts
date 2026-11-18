import { PermissionFlagsBits, type Guild } from "discord.js";
import type { Agent, Store } from "../store.js";

/**
 * Each of a bot's agents gets a mentionable role, "@kpan-codex" for "kpan-agents", so people can
 * address one agent directly from Discord's @ autocomplete. Nobody holds these roles, so they
 * don't show in the member list and mentioning one notifies no one.
 */
export function aliasPrefix(botName: string): string {
  return botName.replace(/[-_ .]*agents?$/i, "") || botName;
}

export function aliasName(botName: string, agent: Pick<Agent, "provider">): string {
  return `${aliasPrefix(botName)}-${agent.provider}`.slice(0, 100);
}

export class Aliases {
  constructor(
    private readonly store: Store,
    private readonly botName: () => string,
  ) {}

  /**
   * Makes the server's roles match the bot's agents: one per agent, named for it, and none for
   * agents no longer set up. Returns why it couldn't, when it couldn't.
   */
  async sync(guild: Guild, agents: Agent[]): Promise<string | undefined> {
    const saved = this.saved(guild.id);
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageRoles))
      return `I need the Manage Roles permission in ${guild.name} to add @${aliasName(this.botName(), { provider: "codex" })}-style names for each agent.`;
    for (const agent of agents) {
      const name = aliasName(this.botName(), agent);
      const existing = saved.get(agent.id) ? await guild.roles.fetch(saved.get(agent.id)!).catch(() => null) : null;
      if (existing) {
        if (existing.name !== name || !existing.mentionable) await existing.edit({ name, mentionable: true, reason: "AgentDock agent name" }).catch(() => {});
        continue;
      }
      // A role by this name left from an earlier setup is reused rather than duplicated.
      const role =
        guild.roles.cache.find((candidate) => candidate.name === name && !candidate.managed && candidate.editable) ??
        (await guild.roles.create({ name, mentionable: true, reason: `So people can mention ${agent.name} on this bot directly` }).catch(() => null));
      if (role && !role.mentionable) await role.edit({ mentionable: true }).catch(() => {});
      if (role) this.store.setSetting(key(guild.id, agent.id), role.id);
    }
    for (const [agentId, roleId] of saved) {
      if (agents.some((agent) => agent.id === agentId)) continue;
      await (await guild.roles.fetch(roleId).catch(() => null))?.delete("That agent isn't set up on this bot any more").catch(() => {});
      this.store.deleteSetting(key(guild.id, agentId));
    }
    return undefined;
  }

  /** The agent a role stands for in this server, if it's one of this bot's. */
  agentFor(guildId: string, roleId: string): string | undefined {
    for (const [agentId, saved] of this.saved(guildId)) if (saved === roleId) return agentId;
    return undefined;
  }

  /** The role standing for this agent in this server. */
  role(guildId: string, agentId: string): { id: string; name: string } | undefined {
    const id = this.store.setting(key(guildId, agentId));
    return id ? { id, name: aliasName(this.botName(), { provider: agentId as Agent["provider"] }) } : undefined;
  }

  /** Every alias role of this bot in the server. */
  roleIds(guildId: string): string[] {
    return [...this.saved(guildId).values()];
  }

  private saved(guildId: string): Map<string, string> {
    const prefix = `alias:${guildId}:`;
    return new Map(this.store.settingsStartingWith(prefix).map(({ key: name, value }) => [name.slice(prefix.length), value]));
  }
}

const ALIAS = /^(.+)-(claude|codex|antigravity)$/i;

/**
 * The bot an alias role belongs to, for any bot in the server: alias roles are plain roles, so
 * this matches the name's prefix to a bot's own role ("@bub-codex" to the role of "bub-agents").
 */
export function aliasBot(guild: Pick<Guild, "roles">, role: { name: string; tags?: { botId?: string } | null }): string | undefined {
  if (role.tags?.botId) return undefined;
  const prefix = ALIAS.exec(role.name)?.[1]?.toLowerCase();
  if (!prefix) return undefined;
  return guild.roles.cache.find((candidate) => Boolean(candidate.tags?.botId) && aliasPrefix(candidate.name).toLowerCase() === prefix)?.tags?.botId;
}

/** Whether a name looks like an agent alias, which agents may mention without notifying anyone. */
export function isAliasName(name: string): boolean {
  return ALIAS.test(name);
}

function key(guildId: string, agentId: string): string {
  return `alias:${guildId}:${agentId}`;
}
