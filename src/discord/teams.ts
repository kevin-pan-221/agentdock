import type { AnyThreadChannel, Guild, Message } from "discord.js";
import type { Access } from "../access.js";
import type { Router } from "../router.js";
import type { Agent, Store } from "../store.js";
import { joinTeam, SUPERVISED_FROM, type Tagged } from "../team.js";
import { aliasBot, isAliasName, type Aliases } from "./aliases.js";
import { addressedIn } from "./mentions.js";

/** Who is on a thread's team, as people and agents tag them, and which agent supervises it. */
export class Teams {
  constructor(
    private readonly store: Store,
    private readonly router: Pick<Router, "noteArrived" | "supervisor" | "supervise" | "teamIn">,
    private readonly aliases: Pick<Aliases, "agentFor" | "role">,
    private readonly access: Pick<Access, "canUse">,
    /** This bot's user ID. */
    private readonly me: () => string,
    /** The agent of this bot that answers in a channel when only the bot is tagged. */
    private readonly answering: (channelId: string) => Agent | undefined,
  ) {}

  /**
   * Keeps the list of agents tagged in a thread, on the bot whose agent was tagged first. The
   * third makes that first one the supervisor; the list goes in the thread's shared note.
   * `opening`: the request the thread was opened for, so nobody came before it.
   */
  async count(message: Message, thread: AnyThreadChannel, opening = false): Promise<void> {
    if (message.author.bot) this.router.noteArrived(thread, message);
    const key = `team:${thread.id}`;
    const joining = this.tagged(message, thread.id);
    const before = this.store.setting(key);
    if (!joining.length || before === "[]") return;
    if (before === undefined) {
      // Only a person's tag starts a team, and only the first agent's bot keeps it.
      if (message.author.bot) return;
      const first = this.own(thread.guild, joining[0]!.name);
      if (!first || !this.access.canUse(message.author.id, message.member, first.id)) return;
      const earlier = opening ? undefined : await thread.messages.fetch({ limit: 100, before: message.id }).catch(() => undefined);
      if (earlier?.some((other) => other.author.bot)) return void this.store.setSetting(key, "[]");
    }
    // Read again: another message may have been counted while this one waited.
    const team = JSON.parse(this.store.setting(key) ?? "[]") as string[];
    const now = joinTeam(team, joining);
    if (now.join() === team.join()) return;
    this.store.setSetting(key, JSON.stringify(now));
    const current = this.router.supervisor(thread.id);
    const supervisor = current ?? (now.length >= SUPERVISED_FROM ? this.own(thread.guild, now[0]!) : undefined);
    if (supervisor) await this.router.supervise(thread, supervisor, now);
  }

  /** "@nova-codex take over": a person picks the thread's supervisor, who carries on with the note as it is. */
  async takeOver(message: Message, agent: Agent | undefined): Promise<void> {
    const say = async (content: string) => void (await message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {}));
    const thread = message.channel;
    if (!thread.isThread()) return say("Say that in the thread it should supervise.");
    if (!agent || this.store.agentOff(agent.id) || !this.access.canUse(message.author.id, message.member, agent.id))
      return say(`${agent ? `**${agent.name}**` : "My agent"} isn't available to you here.`);
    const name = this.agentName(thread.guild, agent);
    // Whoever worked here before: the note's team, else the agents tagged lately.
    const team = (await this.router.teamIn(thread)) ?? (await this.lately(thread));
    const now = [name, ...team.filter((other) => other !== name)];
    this.store.setSetting(`team:${thread.id}`, JSON.stringify(now));
    // A new lead isn't held to a `/finalize` from before it; its next request says so.
    if (this.store.setting(`finalizing:${thread.id}`)) this.store.setSetting(`finalizing:${thread.id}`, "over");
    await this.router.supervise(thread, agent, now);
    return say(`**${agent.name}** supervises this thread now, and keeps its shared note.`);
  }

  private async lately(thread: AnyThreadChannel): Promise<string[]> {
    const recent = [...((await thread.messages.fetch({ limit: 100 }).catch(() => null))?.values() ?? [])].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    return recent.reduce((team, message) => joinTeam(team, this.tagged(message, thread.id)), [] as string[]);
  }

  /** The agent of this bot that goes by an @name. */
  private own(guild: Guild, name: string): Agent | undefined {
    return this.store.agents().find((agent) => this.agentName(guild, agent) === name);
  }

  private agentName(guild: Guild, agent: Agent): string {
    return this.aliases.role(guild.id, agent.id)?.name ?? agent.name;
  }

  /** The agents a message tags, by @name; one tagged as just its bot is this bot's answering agent, or unknown on another's. */
  private tagged(message: Message, threadId: string): Tagged[] {
    const guild = message.guild!;
    return addressedIn(message, this.me(), this.aliases).tokens.map((token) => {
      const role = message.mentions.roles.get(/^<@&(\d+)>$/.exec(token)?.[1] ?? "");
      const alias = role && !role.tags?.botId ? role : undefined;
      const bot = alias ? (this.aliases.agentFor(guild.id, alias.id) ? this.me() : aliasBot(guild, alias)!) : (role?.tags?.botId ?? /\d+/.exec(token)![0]);
      const botName = guild.members.cache.get(bot)?.user.username ?? guild.roles.cache.find((other) => other.tags?.botId === bot)?.name ?? bot;
      if (alias) return { name: alias.name, bot: botName, botAgents: [], unnamed: false };
      if (bot === this.me()) {
        const agent = this.answering(threadId);
        return { name: agent ? this.agentName(guild, agent) : botName, bot: botName, botAgents: this.store.agents().map((own) => this.agentName(guild, own)), unnamed: true };
      }
      const botAgents = guild.roles.cache.filter((other) => isAliasName(other.name) && aliasBot(guild, other) === bot).map((other) => other.name);
      return { name: botName, bot: botName, botAgents, unnamed: true };
    });
  }
}
