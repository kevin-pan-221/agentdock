import { versionLabel } from "../version.js";
import {
  ChannelType,
  ForumChannel,
  type Guild,
  MessageFlags,
  NewsChannel,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextChannel,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Access } from "../access.js";
import { NPX_AGENTDOCK } from "../command.js";
import { AlertError, parseRepo, type AlertChannel, type Alerts, type Blocker } from "../alerts.js";
import { aliasBot, aliasPrefix, readRename } from "./aliases.js";
import { STOP_PREFIX } from "./card.js";
import { channelDeleted } from "./channels.js";
import type { Router } from "../router.js";
import type { Agent, Store } from "../store.js";
import type { Aliases } from "./aliases.js";
import type { AgentsPanel } from "./panel.js";
import type { Swarms } from "./swarm.js";

export const COMMANDS = [
  new SlashCommandBuilder()
    .setName("agents")
    .setDescription("This bot's agents: what they're doing, who can use them, and their settings")
    .addSubcommand((sub) => sub.setName("settings").setDescription("What the agents are doing, who can use them, and their models"))
    .addSubcommand((sub) =>
      sub
        .setName("disable")
        .setDescription("Turn one agent off, keeping its setup (bot owner only)")
        .addMentionableOption((option) => option.setName("agent").setDescription("The agent's @name, like @nova-codex").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("enable")
        .setDescription("Turn an agent back on (bot owner only)")
        .addMentionableOption((option) => option.setName("agent").setDescription("The agent's @name, like @nova-codex").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("rename")
        .setDescription("Change what the agents are called, like @orbit-codex (bot owner only)")
        .addStringOption((option) => option.setName("name").setDescription("The new name, like orbit; the bot's own name puts it back").setRequired(true).setMaxLength(32)),
    ),
  new SlashCommandBuilder()
    .setName("swarm")
    .setDescription("One agent plans a goal and leads every agent here that you can use, other people's too")
    .addMentionableOption((option) => option.setName("agent").setDescription("Which of this bot's agents leads, like @nova-codex").setRequired(true)),
  new SlashCommandBuilder().setName("finalize").setDescription("Have this thread's lead wrap the work up into a usable version, fast"),
  new SlashCommandBuilder().setName("status").setDescription("What this bot's agents are doing, here or anywhere"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop this bot's agents in this thread"),
  new SlashCommandBuilder().setName("help").setDescription("How to talk to this bot's agents, and how to get your own"),
  new SlashCommandBuilder()
    .setName("alerts")
    .setDescription("GitHub alerts for pull requests, issues and commits, in a channel you pick (bot owner only)")
    .addSubcommand((sub) =>
      sub
        .setName("connect")
        .setDescription("Post a repository's pull requests, issues and commits in a channel you pick")
        .addStringOption((option) => option.setName("repo").setDescription("GitHub link or owner/name").setRequired(true))
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where its alerts go, like #alerts")
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("disconnect")
        .setDescription("Stop alerts for a repository")
        .addStringOption((option) => option.setName("repo").setDescription("owner/name").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("Repositories this bot posts alerts for")),
].map((command) => command.toJSON());

/** How someone gets AgentDock onto their machine. */
/** People reading /help don't have AgentDock yet, so they get the npx command. */
export const GET_AGENTDOCK = NPX_AGENTDOCK;

export interface CommandContext {
  store: Store;
  router: Router;
  access: Access;
  alerts: Alerts;
  /** Each agent's @name role per server. */
  aliases: Aliases;
  swarms: Pick<Swarms, "open">;
  /** The server's #tasks channel, when this bot can open threads in it. */
  tasksChannel(guild: Guild | null): TextChannel | undefined;
  /** What's missing of the shared #tasks and #alerts channels in a server, and why. */
  channelNotes(guildId: string): string[];
  ownerId(): string;
  /** The bot's own mention. */
  me(): string;
}

/** `agents`: each agent's @name in this server, when they have them. */
export function help(me: string, agents: string[] = []): string {
  return [
    `**Talk to me like a person.** Mention me anywhere with what you want, e.g. \`@me fix the flaky login test\`. I answer in a thread; mention me again there to follow up.`,
    ...(agents.length
      ? [`Or mention one of my agents by name: ${agents.join(", ")}. Every agent you @mention joins one thread: the first named leads and briefs the rest, who start when it does.`]
      : []),
    "",
    "**Things you can say** (after mentioning me)",
    "- `stop`, or the Stop button on a card: stop what I'm doing in this thread (anyone who can use me can)",
    "- `thanks`: I'll react ❤️ (I react ✅ when I start on a request, ⏳ when it's queued behind another)",
    "- `status` or `what are you doing?`: progress, while I'm working",
    "- `settings`: who can use me and my agents, and their models, opened just for you; said to one agent's @name, that agent's",
    "- `join`, while you're in a voice channel: I join, read out agents' questions and approvals and say when one can't finish, and agents speak up (🔊 in the thread) when they have something to say, each in its own voice; `quiet` cuts me off, `leave` sends me away",
    "- `use codex`, or `codex: fix the test`: pick which agent answers in this thread (Claude Code, Codex or Antigravity); `codex and antigravity: …` asks both, and they can hand work to each other",
    "- Each thread works in one directory, for every agent in it: unless there's only one, I ask in the thread: reply with a number from the list, a directory's name, `none` or `new my-app`. Put `dir:web` or `repo:owner/web` in the first message to skip the question. `switch directory` asks again, and `new directory my-app` moves the thread to a new one",
    "- Attach files (images, PDFs, anything) to a request and the agent gets them; agents can post files from their directory back",
    "- Answer my questions and approvals by replying in the thread: `yes`, `no`, `always`, an option's number, or your own words",
    "- Mention several bots in one message and we all work in the same thread; I can mention another bot too, to hand it something",
    "",
    "**Commands**: `/swarm` (pick one of my agents to lead, then give it a goal in the thread: it plans, and puts every agent you can use here to work, other people's too), `/agents settings` (who can use me, models), `/agents disable` and `/agents enable` with an agent's @name (my owner turns one agent off or back on), `/agents rename` (my owner changes what we're called), `/finalize` (in a thread: the lead stops adding and wraps the work up into a usable version), `/status`, `/stop`, `/alerts` (GitHub pull requests, issues and commits, for my owner)",
    "",
    "**Want your own agent bot?** It runs on your machine with the Claude Code, Codex or Antigravity you're signed in to there:",
    "1. At <https://discord.com/developers/applications>, click **New Application** (its name is what people will @mention), then on **Bot**, **Reset Token** and copy it. Keep it secret: never paste it in Discord.",
    `2. On your machine, run \`${GET_AGENTDOCK} setup\` and paste the token there. It prints an invite link for your bot.`,
    `3. Have someone with Manage Server open the invite link, then run \`${GET_AGENTDOCK} start\`.`,
    // Each bot runs its owner's copy, so this shows whether one is behind: restarting it updates it.
    `-# ${versionLabel()}`,
  ]
    .join("\n")
    .replaceAll("@me", me);
}

/**
 * The agent an `/agents enable|disable` mention means: one of this bot's agents by its @name
 * role. Anything else (a person, the bot itself, another bot's agent, an unrelated role) is
 * explained rather than guessed at.
 */
export function agentFromMention(
  context: Pick<CommandContext, "store" | "aliases">,
  interaction: Pick<ChatInputCommandInteraction, "guild" | "guildId" | "client" | "options">,
): { agent: Agent } | { problem: string } {
  const option = interaction.options.get("agent", true);
  const mine = agentNames(context, interaction.guildId).join(", ");
  const pick = mine ? ` Pick one of mine: ${mine}.` : "";
  if (option.user) {
    if (option.user.id === interaction.client.user.id) return { problem: `That's me, the whole bot.${pick}` };
    return { problem: `${option.user} is ${option.user.bot ? "another bot" : "a person"}, not one of my agents.${pick}` };
  }
  const role = option.role;
  const agentId = role && interaction.guildId ? context.aliases.agentFor(interaction.guildId, role.id) : undefined;
  const agent = agentId ? context.store.agent(agentId) : undefined;
  if (agent) return { agent };
  // A cached role names its bot as `botId`; one straight from Discord's API, as `bot_id`.
  const tags = (role && "tags" in role ? role.tags : undefined) as { botId?: string; bot_id?: string } | null | undefined;
  const botId = tags?.botId ?? tags?.bot_id;
  if (botId === interaction.client.user.id) return { problem: `That's my own role, for the whole bot.${pick}` };
  const owner = role && interaction.guild ? aliasBot(interaction.guild, { id: role.id, name: role.name, tags: botId ? { botId } : null }) : undefined;
  if (owner) return { problem: `${role} is one of <@${owner}>'s agents, not mine.${pick}` };
  return { problem: `${role ?? "That"} isn't one of my agents.${pick}` };
}

/** Turns an agent on or off, and says where it stands; doing it twice is harmless. */
export function setAgentOn(context: Pick<CommandContext, "store">, agent: Agent, on: boolean): string {
  const was = !context.store.agentOff(agent.id);
  context.store.setAgentOff(agent.id, !on);
  if (was === on) return `**${agent.name}** is already ${on ? "on" : "off"}.`;
  return on
    ? `**${agent.name}** is on again: same model, sessions and threads as before.`
    : `**${agent.name}** is off. Its setup, sessions and @name stay; anything it's already working on or has queued still finishes, and new requests for it get told it's off. \`/agents enable\` turns it back on.`;
}

/** Each agent's @name role in a server, as mentions. */
export function agentNames(context: Pick<CommandContext, "store" | "aliases">, guildId: string | null): string[] {
  if (!guildId) return [];
  return context.store.agents().flatMap((agent) => {
    const role = context.aliases.role(guildId, agent.id);
    return role ? [`<@&${role.id}>`] : [];
  });
}

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext, panel: AgentsPanel) {
  const userId = interaction.user.id;
  const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  try {
    if (interaction.commandName === "help") return await say(help(context.me(), agentNames(context, interaction.guildId)));
    if (interaction.commandName === "agents") {
      const sub = interaction.options.getSubcommand(false) ?? "settings";
      if (sub === "settings") return await panel.open(interaction);
      if (sub === "rename") {
        if (!context.access.isOwner(userId)) return await say("Only my owner can rename me.");
        return await rename(interaction, context);
      }
      if (!context.access.isOwner(userId)) return await say("Only my owner can turn agents on or off.");
      const found = agentFromMention(context, interaction);
      if ("problem" in found) return await say(found.problem);
      const said = setAgentOn(context, found.agent, sub === "enable");
      context.router.onBusyChange?.();
      return await say(said);
    }
    if (interaction.commandName === "swarm") return await startSwarm(interaction, context);
    if (interaction.commandName === "alerts") {
      if (!context.access.isOwner(userId)) return await say("Alerts use my owner's GitHub login, so only they can set them up. You can get your own bot: see /help.");
      return await alertsCommand(interaction, context);
    }
    if (!context.access.canUseAny(userId, interaction.member, context.store.agents().map((agent) => agent.id)))
      return await say(`These are <@${context.ownerId()}>'s agents, and you're not on their list. They can add you, or one of your roles, in /agents settings.`);
    if (interaction.commandName === "stop") {
      const stopped = context.router.stop(interaction.channelId, { id: userId, member: interaction.member });
      if (!stopped.length) return await say("Nothing you can stop is running here.");
      return await interaction.reply({ content: `Stopping ${stopped.join(", ")}… (<@${userId}>)`, allowedMentions: { parse: [] } });
    }
    if (interaction.commandName === "finalize") return await finalize(interaction, context);
    if (interaction.commandName === "status") {
      const here = context.router.status(interaction.channelId);
      if (here.length) return await say(here.join("\n"));
      return await say(context.store.agents().map((agent) => context.router.agentStatus(agent)).join("\n\n") || "No agents are set up on this bot.");
    }
  } catch (error) {
    console.error(`/${interaction.commandName} failed`, error);
    if (interaction.deferred) await interaction.editReply("Something went wrong; the details are in the bot's log.").catch(() => {});
    else if (!interaction.replied) await say("Something went wrong; the details are in the bot's log.").catch(() => {});
  }
}

/** `/swarm`: opens the thread and leaves the rest to it. */
export async function startSwarm(interaction: ChatInputCommandInteraction, context: Pick<CommandContext, "store" | "aliases" | "access" | "swarms" | "tasksChannel">) {
  const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const found = agentFromMention(context, interaction);
  if ("problem" in found) return void (await say(`${found.problem} Another bot's agents lead swarms started with that bot's own \`/swarm\`.`));
  const { agent } = found;
  if (!context.access.canUse(interaction.user.id, interaction.member, agent.id)) return void (await say(`**${agent.name}** isn't open to you; <@${agent.ownerId}> can change that in /agents settings.`));
  if (context.store.agentOff(agent.id)) return void (await say(`**${agent.name}** is turned off.`));
  const here = interaction.channel?.isThread() ? interaction.channel.parent : interaction.channel;
  const channel = context.tasksChannel(interaction.guild) ?? (here instanceof TextChannel ? here : undefined);
  if (!channel) return void (await say("I need a text channel to open the swarm's thread in. Run this in one."));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const thread = await context.swarms.open(channel, agent, interaction.user.id, interaction.guild!);
  await interaction.editReply({ content: `Your swarm is in ${thread}: answer the questions there and it starts.` });
}

/** `/finalize`, in a thread: this bot's agent leading it gets the finalize brief, and everyone sees who asked. */
export async function finalize(interaction: ChatInputCommandInteraction, context: Pick<CommandContext, "router" | "access" | "store">) {
  const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const thread = interaction.channel?.isThread() ? interaction.channel : undefined;
  if (!thread) return void (await say("Run `/finalize` in the thread whose work should wrap up."));
  const lead = context.router.leadIn(thread.id);
  if (lead === "elsewhere") return void (await say("Another bot's agent leads this thread: use that bot's `/finalize`."));
  if (!lead) return void (await say("None of my agents work in this thread."));
  if (!context.access.canUse(interaction.user.id, interaction.member, lead.id)) return void (await say(`**${lead.name}** isn't open to you; <@${lead.ownerId}> can change that in /agents settings.`));
  if (context.store.agentOff(lead.id)) return void (await say(`**${lead.name}** is turned off.`));
  await interaction.reply({ content: `🏁 <@${interaction.user.id}> asked **${lead.name}** to finalize: no new parts, everything on the shared branch, run and checked, then a summary of how to use it.`, allowedMentions: { parse: [] } });
  const message = await interaction.fetchReply();
  await context.router.finalize(thread, lead, { id: interaction.user.id, member: interaction.member }, message);
}

/** The Stop button on a working card: stops that agent's turn, for anyone who may stop it here, as saying "stop" to it does. */
export async function stopTurn(interaction: ButtonInteraction, router: Pick<Router, "stop">) {
  const stopped = router.stop(interaction.channelId, { id: interaction.user.id, member: interaction.member }, interaction.customId.slice(STOP_PREFIX.length));
  if (!stopped.length)
    return void (await interaction.reply({ content: "I can't stop that: it has finished, or you're not on the list to use that agent.", flags: MessageFlags.Ephemeral }));
  // The button goes at once, since stopping can take a few seconds and the card stays until then.
  await interaction.update({ components: [] });
  await interaction.followUp({ content: `Stopping ${stopped.join(", ")}… (<@${interaction.user.id}>)`, allowedMentions: { parse: [] } });
}

/**
 * `/agents rename`: the agents' @names and the bot's nickname, in every server it's in. The
 * username is the Discord application's and only changes in the developer portal.
 */
async function rename(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const read = readRename(interaction.options.getString("name", true));
  if ("problem" in read) return interaction.reply({ content: read.problem, flags: MessageFlags.Ephemeral });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const guilds = [...interaction.client.guilds.cache.values()];
  // Nothing changes unless the name is free everywhere.
  const clashes = guilds.map((guild) => context.aliases.clash(guild, read.prefix)).filter((clash): clash is string => Boolean(clash));
  if (clashes.length) return interaction.editReply({ content: `Can't use **${read.prefix}**: ${clashes.join(" ")}`, allowedMentions: { parse: [] } });
  context.aliases.setPrefix(read.prefix);
  const problems = (await Promise.all(guilds.map((guild) => context.aliases.apply(guild, context.store.agents(), true)))).flat();
  const prefix = context.aliases.prefix();
  const names = context.store.agents().map((agent) => `@${prefix}-${agent.provider}`);
  const username = interaction.client.user.username;
  return interaction.editReply({
    content: [
      context.aliases.renamed()
        ? `I'm **${prefix}-agents** in ${guilds.length === 1 ? "this server" : `all ${guilds.length} servers I'm in`}, and my agents are ${names.join(", ")}. Mentions, threads and sessions carry on as before.`
        : `Back to my own name: I'm **${username}**, and my agents are ${names.join(", ")}.`,
      `-# My Discord username stays **${username}**; that one only changes in the developer portal. \`/agents rename name:${aliasPrefix(username)}\` undoes this.`,
      ...problems.map((problem) => `- ${problem}`),
    ].join("\n"),
    allowedMentions: { parse: [] },
  });
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, context: CommandContext) {
  const typed = interaction.options.getFocused().toLowerCase();
  await interaction.respond(
    context.alerts
      .repos()
      .map(({ repo }) => repo)
      .filter((repo) => repo.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((repo) => ({ name: repo, value: repo })),
  );
}

/**
 * Where alerts go: this channel or thread. Webhooks (instant alerts) belong to a channel, so a
 * thread uses its parent's; when the bot may not make them, `noWebhooks` says what's missing.
 */
async function alertChannel(interaction: ChatInputCommandInteraction): Promise<AlertChannel | string> {
  const picked = interaction.options.getChannel("channel", true);
  const channel = await interaction.guild?.channels.fetch(picked.id).catch(() => null);
  const me = interaction.guild?.members.me;
  if (!channel || !me || !("send" in channel)) return `I can't find ${picked}, or can't post there.`;
  const canPost = channel.permissionsFor(me).has([
    PermissionFlagsBits.ViewChannel,
    channel.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
  ]);
  if (!canPost) return `I can't post in ${channel}: I need View Channel, ${channel.isThread() ? "Send Messages in Threads" : "Send Messages"} and Embed Links there.`;
  const thread = channel.isThread() ? channel : undefined;
  const owner = thread ? thread.parent : channel;
  if (!(owner instanceof TextChannel || owner instanceof NewsChannel || owner instanceof ForumChannel) || !me)
    return {
      id: channel.id,
      noWebhooks: "this kind of channel can't take webhooks. Pick a text channel, or a thread in one, for instant alerts.",
    };
  if (!owner.permissionsFor(me).has(PermissionFlagsBits.ManageWebhooks)) {
    const role = me.roles.botRole;
    return {
      id: channel.id,
      noWebhooks: [
        `I don't have Discord's **Manage Webhooks** permission in ${owner}${thread ? " (a thread's alerts come through its channel)" : ""}.`,
        `This is a Discord permission: being an admin of the repo on GitHub doesn't grant it.`,
        `A server admin can give it to ${role ? `${role}` : "my role"} in Server Settings → Roles, or just for ${owner} in its Edit Channel → Permissions.`,
      ].join(" "),
    };
  }
  return {
    id: channel.id,
    ...(thread ? { threadId: thread.id } : {}),
    webhooks: {
      channelId: owner.id,
      fetch: async () => new Map((await owner.fetchWebhooks()).entries()),
      create: () => owner.createWebhook({ name: "GitHub", reason: "GitHub alerts" }),
    },
  };
}

/** Why alerts aren't instant, and how to make them so. */
export function notInstant(blocker: Blocker): string {
  const what = blocker.side === "discord" ? "On Discord's side" : "On GitHub's side";
  return `${what}: ${blocker.reason.replace(/^GitHub said no: /, "")}\nOnce that's sorted, run \`/alerts connect\` again with the same channel to switch to instant alerts; nothing is posted twice.`;
}

async function alertsCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  const reply = (content: string) =>
    interaction.deferred ? interaction.editReply({ content, allowedMentions: { parse: [] } }) : interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (sub === "list") {
    const repos = context.alerts.repos();
    const how = { webhook: "instant", watching: "checked every ~2 minutes while I'm running" };
    if (repos.length) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const lines = await Promise.all(
      repos.map(async ({ repo, channelId, how: kind }) => {
        if (!channelId) return `- \`${repo}\` in an unknown channel · ${how[kind]}`;
        // Discord shows a deleted channel as "#unknown", which doesn't say what to do.
        if (await channelDeleted(interaction.client, channelId)) return `- \`${repo}\` · its channel was deleted, so nothing is posted. \`/alerts disconnect\` it, then connect it again with another channel.`;
        return `- \`${repo}\` in <#${channelId}> · ${how[kind]}`;
      }),
    );
    return reply(lines.join("\n") || "No repositories connected.");
  }
  const repo = interaction.options.getString("repo", true).trim();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (sub === "disconnect") {
      const removed = await context.alerts.disconnect(repo);
      return await reply(removed ? `Disconnected \`${repo}\`.` : `\`${repo}\` wasn't connected.`);
    }
    const channel = await alertChannel(interaction);
    if (typeof channel === "string") return await reply(channel);
    // A repo posts to one place; moving it is disconnect then connect, so nothing goes to both.
    const existing = context.alerts.repos().find((connected) => connected.repo.toLowerCase() === parseRepo(repo)?.toLowerCase());
    if (existing?.channelId && existing.channelId !== channel.id)
      return await reply(`\`${existing.repo}\` already posts in <#${existing.channelId}>. To move it, \`/alerts disconnect\` it, then connect it again with <#${channel.id}>.`);
    const result = await context.alerts.connect(repo, channel);
    const where = `<#${channel.id}>`;
    if (result.outcome === "already")
      return await reply(
        result.how === "webhook"
          ? `\`${result.repo}\` already posts in ${where}, with instant alerts for pull requests, issues and commits.`
          : `\`${result.repo}\` already posts in ${where}, checked every ~2 minutes while I'm running.${result.blocker ? `\n${notInstant(result.blocker)}` : ""}`,
      );
    if (result.outcome === "connected") return await reply(`Pull requests, issues and commits from \`${result.repo}\` will appear in ${where} right away, even while I'm offline.`);
    const lines = [
      `Watching \`${result.repo}\`: new pull requests, merges, reviews, issues and commits show up in ${where} within a few minutes while I'm running, and I catch up on what I missed after a restart.`,
      "",
      notInstant(result.blocker),
    ];
    // The payload URL can post into this channel, so it only ever goes to the owner, privately.
    if (result.manual)
      lines.push(
        "",
        `For instant alerts, an admin of \`${result.repo}\` can add a webhook at ${result.manual.settingsUrl}: payload URL below, content type \`application/json\`, events **Pull requests**, **Pull request reviews**, **Pull request review comments**, **Issues** and **Pushes**. Then disconnect and connect again with the same channel, so nothing is posted twice.`,
        "```",
        result.manual.payloadUrl,
        "```",
      );
    return await reply(lines.join("\n"));
  } catch (error) {
    if (!(error instanceof AlertError)) throw error;
    return await reply(error.message);
  }
}
