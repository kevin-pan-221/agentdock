import { PermissionFlagsBits, type Guild } from "discord.js";
import { PROVIDERS } from "../agents/types.js";
import type { Agent, Store } from "../store.js";

/**
 * Each of a bot's agents gets a mentionable role, "@kpan-codex" for "kpan-agents", so people can
 * address one agent directly from Discord's @ autocomplete. Only the bot itself holds them: that
 * marks whose agents they are for other bots, whatever they're called, and notifies no person.
 */
export function aliasPrefix(botName: string): string {
  return botName.replace(/[-_ .]*agents?$/i, "") || botName;
}

export function aliasName(botName: string, agent: Pick<Agent, "provider">): string {
  return `${aliasPrefix(botName)}-${agent.provider}`.slice(0, 100);
}

/** The setting holding a name the owner picked with `/agents rename`, instead of the username's. */
const PREFIX_SETTING = "aliasPrefix";
/** Short enough that "<name>-agents" fits a server nickname (32 characters). */
const RENAME = /^[a-z0-9][a-z0-9_-]{0,24}$/i;

/** What `/agents rename` takes: "orbit" or "orbit-agents" both mean the name "orbit". */
export function readRename(input: string): { prefix: string } | { problem: string } {
  const prefix = aliasPrefix(input.trim().replace(/^@/, ""));
  if (!RENAME.test(prefix)) return { problem: "Pick a name of up to 25 letters, digits, `-` or `_`, like `orbit`." };
  return { prefix };
}

export class Aliases {
  constructor(
    private readonly store: Store,
    /** The bot's Discord username. */
    private readonly username: () => string,
  ) {}

  /** What the agents' @names start with: the name the owner picked, else the username's. */
  prefix(): string {
    return this.store.setting(PREFIX_SETTING) ?? aliasPrefix(this.username());
  }

  /** Whether the owner renamed the bot, so its server nickname shows the new name too. */
  renamed(): boolean {
    return this.store.setting(PREFIX_SETTING) !== undefined;
  }

  /** Saves a new name; the username's own name clears it, which is how a rename is undone. */
  setPrefix(prefix: string) {
    if (prefix.toLowerCase() === aliasPrefix(this.username()).toLowerCase()) this.store.deleteSetting(PREFIX_SETTING);
    else this.store.setSetting(PREFIX_SETTING, prefix);
  }

  private name(agent: Pick<Agent, "provider">): string {
    return `${this.prefix()}-${agent.provider}`.slice(0, 100);
  }

  /** Why this server can't take the name: a role by one of its @names, or another bot by it. */
  clash(guild: Guild, prefix: string): string | undefined {
    const mine = new Set(this.saved(guild.id).values());
    const wanted = new Set(PROVIDERS.map((provider) => `${prefix}-${provider}`.toLowerCase()));
    const role = guild.roles.cache.find((candidate) => wanted.has(candidate.name.toLowerCase()) && !mine.has(candidate.id));
    if (role) return `${guild.name} already has a role called @${role.name}.`;
    const me = guild.client?.user?.id;
    const bot = guild.roles.cache.find((candidate) => Boolean(candidate.tags?.botId) && candidate.tags!.botId !== me && aliasPrefix(candidate.name).toLowerCase() === prefix.toLowerCase());
    if (bot) return `another bot in ${guild.name} already goes by ${prefix} (<@${bot.tags!.botId}>).`;
    return undefined;
  }

  /**
   * Puts the current name on a server: the @name roles (renamed in place, so mentions, routing
   * and sessions carry on) and, after a rename, the bot's nickname there.
   */
  async apply(guild: Guild, agents: Agent[], nickname: boolean): Promise<string[]> {
    const problems: string[] = [];
    const roles = await this.sync(guild, agents).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if (roles) problems.push(roles);
    if (nickname) {
      const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      const nick = this.renamed() ? `${this.prefix()}-agents` : null;
      if (me && me.nickname !== nick)
        await me.setNickname(nick, "AgentDock rename").catch(() => problems.push(`I couldn't change my nickname in ${guild.name}: I need Change Nickname there.`));
    }
    return problems;
  }

  /**
   * Makes the server's roles match the bot's agents: one per agent, named for it, and none for
   * agents no longer set up. Returns why it couldn't, when it couldn't.
   */
  async sync(guild: Guild, agents: Agent[]): Promise<string | undefined> {
    const saved = this.saved(guild.id);
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageRoles))
      return `I need the Manage Roles permission in ${guild.name} to add @${this.name({ provider: "codex" })}-style names for each agent.`;
    // Holding its own @name roles is how other bots tell whose agents they are. Discord only lets a
    // bot give itself roles below its own, which a re-invite can move to the bottom of the list.
    const unheld: string[] = [];
    const hold = async (roleId: string, name: string) => {
      if (me.roles.cache.has(roleId)) return;
      const added = await me.roles.add(roleId, "Marks this bot's agent names as its own").then(
        () => true,
        () => false,
      );
      if (!added) unheld.push(`@${name}`);
    };
    for (const agent of agents) {
      const name = this.name(agent);
      const existing = saved.get(agent.id) ? await guild.roles.fetch(saved.get(agent.id)!).catch(() => null) : null;
      if (existing) {
        if (existing.name !== name || !existing.mentionable) await existing.edit({ name, mentionable: true, reason: "AgentDock agent name" }).catch(() => {});
        await hold(existing.id, name);
        continue;
      }
      // A role by this name left from an earlier setup is reused rather than duplicated.
      const role =
        guild.roles.cache.find((candidate) => candidate.name === name && !candidate.managed && candidate.editable) ??
        (await guild.roles.create({ name, mentionable: true, reason: `So people can mention ${agent.name} on this bot directly` }).catch(() => null));
      if (role && !role.mentionable) await role.edit({ mentionable: true }).catch(() => {});
      if (!role) continue;
      this.store.setSetting(key(guild.id, agent.id), role.id);
      await hold(role.id, name);
    }
    for (const [agentId, roleId] of saved) {
      if (agents.some((agent) => agent.id === agentId)) continue;
      await (await guild.roles.fetch(roleId).catch(() => null))?.delete("That agent isn't set up on this bot any more").catch(() => {});
      this.store.deleteSetting(key(guild.id, agentId));
    }
    if (unheld.length)
      return `I couldn't give myself ${unheld.join(", ")} in ${guild.name}, so other bots may not tell these agents are mine. In Server Settings → Roles, drag my role (${me.roles.botRole?.name ?? "the one named after me"}) above them, then restart me.`;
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
    return id ? { id, name: this.name({ provider: agentId as Agent["provider"] }) } : undefined;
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
 * The bot an alias role belongs to, for any bot in the server: the bot holding it, or, for bots
 * from before they held their own, the bot whose own role the name starts like ("@bub-codex" for
 * "bub-agents").
 */
export function aliasBot(
  guild: Pick<Guild, "roles"> & { members?: Pick<Guild["members"], "cache"> },
  role: { id?: string; name: string; tags?: { botId?: string } | null },
): string | undefined {
  if (role.tags?.botId) return undefined;
  const holder = role.id ? guild.members?.cache.find((member) => member.user.bot && member.roles.cache.has(role.id!)) : undefined;
  if (holder) return holder.id;
  const prefix = ALIAS.exec(role.name)?.[1]?.toLowerCase();
  if (!prefix) return undefined;
  return guild.roles.cache.find((candidate) => Boolean(candidate.tags?.botId) && aliasPrefix(candidate.name).toLowerCase() === prefix)?.tags?.botId;
}

/**
 * Loads the server's bots as members, so `aliasBot` can see which roles they hold. Without the
 * members intent the bot only knows members that have posted, and a rename doesn't reach it.
 */
export async function loadBots(guild: Guild): Promise<void> {
  const bots = new Set(guild.roles.cache.map((role) => role.tags?.botId).filter((id): id is string => Boolean(id)));
  await Promise.all([...bots].map((id) => guild.members.fetch({ user: id, force: true }).catch(() => null)));
}

/** Whether a name looks like an agent alias, which agents may mention without notifying anyone. */
export function isAliasName(name: string): boolean {
  return ALIAS.test(name);
}

function key(guildId: string, agentId: string): string {
  return `alias:${guildId}:${agentId}`;
}
