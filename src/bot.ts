import { versionLabel } from "./version.js";
import { findSpeech } from "./voice/speech.js";
import { Voice } from "./voice/voice.js";
import { join } from "node:path";
import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  type AnyThreadChannel,
  type ButtonInteraction,
  type Guild,
  type Message,
  type TextChannel,
} from "discord.js";
import { Access } from "./access.js";
import { agentdock } from "./command.js";
import { AgyCliRunner, findAgy } from "./agents/agy.js";
import { antigravitySignedIn, AntigravityRunner, findAntigravity } from "./agents/antigravity.js";
import { ClaudeRunner } from "./agents/claude.js";
import { findClaude, installClaudeSdk, loadClaudeSdk, type ClaudeSdk } from "./agents/claudeSdk.js";
import { resolveCommand } from "./agents/locate.js";
import { CodexAppServer, CodexRunner } from "./agents/codex.js";
import { PROVIDER_NAMES, type AgentRunner, type Level, type Provider } from "./agents/types.js";
import { Alerts, RepoWatcher } from "./alerts.js";
import { aliasBot, Aliases, isAliasName, loadBots } from "./discord/aliases.js";
import { channelDeleted, ensureSharedChannels, sharedChannel } from "./discord/channels.js";
import { addressesAgent, leadingMentions, readableRequest, readTaskNote, taskNote, teamNote, threadTitle } from "./discord/mentions.js";
import { COMMANDS, handleAutocomplete, handleCommand, type CommandContext } from "./discord/commands.js";
import { resolveOwner } from "./discord/identity.js";
import { SKIP_PREFIX } from "./discord/card.js";
import { AgentsPanel, defaultAgent } from "./discord/panel.js";
import { Prompts } from "./discord/prompts.js";
import { LocalHost } from "./hosts/local.js";
import { ownerLog } from "./log.js";
import { collectReport } from "./discord/reports.js";
import { parseAgentChoice, parseIntent } from "./intents.js";
import { takeDirectory } from "./directories.js";
import { acquireLock } from "./lock.js";
import { Projects } from "./projects.js";
import { labelledFor, MAX_HANDOFFS, Router, type Requester } from "./router.js";
import { registerSecret } from "./secrets.js";
import { Store, type Agent } from "./store.js";
import { joinTeam, SUPERVISED_FROM, type Tagged } from "./team.js";

export interface BotSettings {
  token: string;
  /** Folder holding the owner's repos; each folder in it is a directory agents can work in. */
  projectsDir: string;
  agents: Provider[];
  codexPath: string;
  /** The `claude` command, when it isn't on PATH. */
  claudePath?: string;
  antigravityPath?: string;
  /** Google's `agy` CLI, when it isn't on PATH. When it's found, Antigravity runs through it. */
  agyPath?: string;
  /** A cap on the level, set on this machine; nothing in Discord can raise it. */
  max?: Level;
  /** From before levels: the old machine limit. "read" carries over as Read only. */
  allows?: "read" | "edits" | "full";
}

export const INSTALL_CLAUDE = "Install Claude Code (https://claude.com/product/claude-code, or `npm install -g @anthropic-ai/claude-code`), run `claude` once to sign in, then start AgentDock again.";

/**
 * The agent that answers a request naming none: the thread's, else the owner's default, else
 * the first, skipping any turned off. Undefined when every agent is off.
 */
export function answeringAgent(store: Store, channelId: string): Agent | undefined {
  const on = store.agents().filter((agent) => !store.agentOff(agent.id));
  const thread = on.find((agent) => agent.id === store.setting(`agent:${channelId}`));
  return thread ?? defaultAgent(store.setting("defaultAgent"), on);
}


/**
 * One person's bot: it runs on their machine with their own bot token, answers when mentioned,
 * and runs their Claude Code, Codex and Antigravity. Nothing goes through a shared server.
 */
export async function runBot(settings: BotSettings, home: string): Promise<void> {
  let releaseLock: () => void;
  try {
    releaseLock = acquireLock(home);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  registerSecret(settings.token);
  const store = new Store(join(home, "state.sqlite"));
  let ownerId = "";
  const access = new Access(() => ownerId, store, settings.max);
  if (settings.allows === "read" && !store.setting("level")) access.chosenLevel = "read";

  const runners: Partial<Record<Provider, AgentRunner>> = {};
  if (settings.agents.includes("claude")) {
    const executable = findClaude(settings.claudePath);
    if (!executable) console.warn(`Claude Code isn't installed here${settings.claudePath ? ` (looked for ${settings.claudePath})` : ""}. ${INSTALL_CLAUDE}`);
    // Installed before connecting, so the first request doesn't wait on npm.
    await installClaudeSdk(home, (message) => console.log(message)).catch((error: unknown) => console.warn(error instanceof Error ? error.message : error));
    let sdk: Promise<ClaudeSdk> | undefined;
    runners.claude = new ClaudeRunner(undefined, {
      load: () => (sdk ??= loadClaudeSdk(home)),
      executable: executable ?? settings.claudePath ?? "claude",
    });
  }
  if (settings.agents.includes("codex"))
    runners.codex = new CodexRunner(new CodexAppServer(resolveCommand(settings.codexPath, "codex") ?? settings.codexPath), undefined);
  const agy = settings.agents.includes("antigravity") ? findAgy(settings) : undefined;
  if (agy) {
    console.log(`Antigravity runs through the agy CLI at ${agy}, with its own sign-in.`);
    runners.antigravity = new AgyCliRunner(agy);
  } else if (settings.agents.includes("antigravity")) {
    const runtime = findAntigravity(settings.antigravityPath);
    if (!runtime) console.warn(`Antigravity isn't installed here. Run \`${agentdock("install antigravity")}\`.`);
    else if (!antigravitySignedIn()) console.warn(`Antigravity isn't signed in here. Run \`${agentdock("login antigravity")}\`.`);
    runners.antigravity = new AntigravityRunner(runtime);
  }
  const host = new LocalHost(runners, new Projects(settings.projectsDir), () => access.level, join(home, "scratch"), join(home, "worktrees"));

  const client = new Client({
    // Message content lets the bot read replies to its questions and the thread it's asked about.
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates],
    allowedMentions: { parse: [] },
  });
  const me = () => (client.user ? `<@${client.user.id}>` : "me");
  const prompts = new Prompts();
  const aliases = new Aliases(store, () => client.user?.username ?? "agents");
  const log = ownerLog(join(home, "logs"));
  const router = new Router(store, host, prompts, access, me, aliases, log);
  const speech = findSpeech(home);
  const voice = new Voice(speech, log);
  router.onSpeak = (guildId, line, speaker, accent) => voice.say(guildId, line, speaker, accent);
  router.inCall = (guildId) => voice.channelIn(guildId);
  // The bot's dot and the line under its name: whether its agents are free, working or waiting,
  // and where. Changes settle for a few seconds first, since Discord limits how often a bot may change it.
  let shownStatus: string | undefined;
  let statusTimer: NodeJS.Timeout | undefined;
  router.onBusyChange = () => {
    statusTimer ??= setTimeout(() => {
      statusTimer = undefined;
      const { status, watching } = router.presence();
      const shown = `${status}:${watching ?? ""}`;
      if (shown === shownStatus || !client.user) return;
      shownStatus = shown;
      client.user.setPresence({ status, activities: watching ? [{ name: watching, type: ActivityType.Watching }] : [] });
    }, 5_000);
  };
  /** Other bots whose report this bot is collecting now, by thread and bot. */
  const collecting = new Set<string>();
  const alerts = new Alerts(store);
  // Watched repos post as this bot, in the channel each was connected in.
  const watcher = new RepoWatcher(
    store,
    async (channelId, embeds) => {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (channel && "send" in channel && typeof channel.send === "function") await channel.send({ embeds, allowedMentions: { parse: [] } });
    },
    undefined,
    undefined,
    (channelId) => channelDeleted(client, channelId),
  );
  /** Per server, what's missing of #tasks and #alerts, for /agents settings. */
  const channelNotes = new Map<string, string[]>();
  const context: CommandContext = { store, router, access, alerts, aliases, ownerId: () => ownerId, me, channelNotes: (guildId) => channelNotes.get(guildId) ?? [] };
  const panel = new AgentsPanel(context);

  client.once(Events.ClientReady, async (ready) => {
    try {
      ownerId = resolveOwner(undefined, await ready.application.fetch());
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      return shutdown(1);
    }
    const clean = () => void router.cleanWorktrees().catch((error: unknown) => console.warn(error instanceof Error ? error.message : error));
    clean();
    setInterval(clean, 6 * 60 * 60_000).unref();
    // Keep the agents list in step with what this machine was set up to share.
    for (const agent of store.agents()) if (!host.providers.includes(agent.provider)) store.removeAgent(agent.id);
    for (const provider of host.providers) {
      const existing = store.agent(provider);
      store.saveAgent({ id: provider, ownerId, provider, name: PROVIDER_NAMES[provider], model: existing?.model ?? null });
    }
    // Commands registered per server show up at once; global ones can take a while to reach
    // everyone, which looked like the bot having no commands at all.
    await ready.application.commands.set([]).catch(() => {});
    for (const guild of ready.guilds.cache.values()) await joined(guild);
    // Turns cut off by the last shutdown can't resume mid-way; say so where they were running.
    for (const session of store.interruptedSessions()) {
      store.saveSession({ ...session, status: "stopped" });
      const thread = await client.channels.fetch(session.threadId).catch(() => null);
      if (thread?.isThread()) await thread.send("-# I restarted while working here. Mention me to continue.").catch(() => {});
    }
    watcher.start();
    router.onBusyChange?.();
    // Listing models can mean starting an agent's CLI, so have them ready for /agents.
    for (const agent of store.agents()) void router.models(agent).catch(() => {});
    const guilds = [...ready.guilds.cache.values()].map((guild) => guild.name);
    log("start", { as: ready.user.tag, version: versionLabel(), agents: store.agents().map((agent) => agent.id), servers: guilds.length });
    console.log(
      `Ready as ${ready.user.tag} (${versionLabel()}): ${store.agents().map((agent) => agent.name).join(", ") || "no agents"}, in ${guilds.join(", ") || `no servers yet (use the invite link from \`${agentdock("invite")}\`)`}.`,
    );
  });

  client.on(Events.GuildCreate, (guild) => void joined(guild, true));
  // Nobody left to hear it: the bot leaves the call too.
  client.on(Events.VoiceStateUpdate, (before) => {
    const channelId = voice.channelIn(before.guild.id);
    const channel = channelId ? before.guild.channels.cache.get(channelId) : undefined;
    if (channel?.isVoiceBased() && !channel.members.some((member) => !member.user.bot)) voice.leave(before.guild.id);
  });

  /**
   * Commands, and an @name for each agent, in a server the bot is in. A renamed bot takes its
   * nickname in a server it's new to; elsewhere a nickname someone set since is left alone.
   */
  async function joined(guild: Guild, isNew = false) {
    await guild.commands.set(COMMANDS).catch((error: unknown) => console.error(`Couldn't add my commands in ${guild.name}: ${error instanceof Error ? error.message : error}`));
    const roleProblems = await aliases.apply(guild, store.agents(), isNew);
    for (const problem of roleProblems) console.warn(problem);
    // Shown to the owner in /agents settings too, since the log is easy to miss.
    channelNotes.set(guild.id, roleProblems);
    void loadBots(guild);
    // In the background: making a channel waits a moment in case another bot is making it too.
    void ensureSharedChannels(guild)
      .catch((error: unknown) => [`Couldn't check for #tasks and #alerts: ${error instanceof Error ? error.message : String(error)}`])
      .then((problems) => {
        channelNotes.set(guild.id, [...roleProblems, ...problems]);
        for (const note of problems) console.warn(`${guild.name}: ${note}`);
      });
  }

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if ((await prompts.handle(interaction)) || (await panel.handle(interaction)) || (await router.handlePicker(interaction))) return;
      if (interaction.isButton() && interaction.customId.startsWith(SKIP_PREFIX)) return void (await skipSpeech(interaction));
      if (interaction.isAutocomplete()) await handleAutocomplete(interaction, context);
      else if (interaction.isChatInputCommand()) await handleCommand(interaction, context, panel);
    } catch (error) {
      console.error("Interaction failed", error);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    if (!message.guild || !client.user || message.webhookId) return;
    // Every message counts here, this bot's own included: its agents bring others in too.
    if (message.channel.isThread()) await countTeam(message, message.channel).catch((error: unknown) => console.error("Counting the team failed", error));
    if (message.author.id === client.user.id) return;
    // An agent @name no bot here holds yet, as far as this bot knows: its bot may be new here.
    const unplaced = message.mentions.roles.some((role) => !role.tags?.botId && isAliasName(role.name) && !aliases.agentFor(role.guild.id, role.id) && !aliasBot(role.guild, role));
    if (unplaced) await refreshBots(message.guild);
    const to = addressing(message);
    // "@nova-codex": a role standing for one of this bot's agents, which goes straight to it.
    const named = to.tokens
      .map((token) => store.agent(aliases.agentFor(message.guild!.id, /^<@&(\d+)>$/.exec(token)?.[1] ?? "") ?? ""))
      .filter((agent): agent is Agent => Boolean(agent));
    // A Discord reply that pings the bot counts, unless the message opens by addressing other agents.
    const repliedTo = !to.opened && message.mentions.repliedUser?.id === client.user.id && message.mentions.users.has(client.user.id);
    const mentioned = to.bots.includes(client.user.id) || repliedTo;
    let reportKey: string | undefined;
    // Only messages for this bot: a busy thread's other traffic would bury what matters.
    if (mentioned || named.length) log("mention", { thread: message.channelId, from: message.author.bot ? `bot ${message.author.username}` : "person", agents: named.map((agent) => agent.id), viaReply: repliedTo && !to.bots.includes(client.user.id) });
    try {
      let requester: Requester;
      if (message.author.bot) {
        // Another agent's bot bringing this one in. It acts for the person driving the thread, so
        // their access applies; and bots may only pass work along so many times in a row.
        if (!mentioned) return;
        // One report is one hand-off, however many of its messages mention this bot: later ones
        // join the report already being collected.
        reportKey = `${message.channelId}:${message.author.id}`;
        if (collecting.has(reportKey)) return void (reportKey = undefined);
        collecting.add(reportKey);
        const person = await drivingPerson(message);
        if (!person) return;
        requester = person;
        const count = router.handOff(message.channelId);
        if (count > MAX_HANDOFFS) {
          if (count === MAX_HANDOFFS + 1)
            // Not a ping: the other bot would take a reply that pings it as more work.
            await message
              .reply({ content: `-# The agents have handed off ${MAX_HANDOFFS} times in a row here. Someone needs to mention me to go on.`, allowedMentions: { parse: [], repliedUser: false } })
              .catch(() => {});
          return;
        }
      } else {
        router.personPosted(message.channelId);
        // A plain message in a thread may answer a question or approval card, or "which directory?".
        // So may a Discord reply to a card with no @ typed, though Discord counts the reply as a mention.
        if (!to.tokens.length && message.channel.isThread()) {
          const answered = repliedTo ? await prompts.answer(message, true) : (await prompts.answer(message)) || (await router.answerDirectory(message));
          if (answered) return;
        }
        // A plain "stop" in a thread stops this bot's agents there, as "@bot stop" does.
        if (!mentioned && !to.tokens.length && message.channel.isThread() && parseIntent(message.content)?.kind === "stop") {
          const stopped = router.stop(message.channelId, { id: message.author.id, member: message.member });
          if (stopped.length) await message.reply({ content: `Stopping ${stopped.join(", ")}.`, allowedMentions: { parse: [] } }).catch(() => {});
          return;
        }
        if (!mentioned) return;
        requester = { id: message.author.id, member: message.member };
        const intent = parseIntent(readableRequest(message.content, new Set(to.tokens), () => undefined));
        // "@me settings" or "@nova-codex settings": anyone may ask; the panel shows each person what's theirs to see.
        if (intent?.kind === "settings") return void (await panel.offer(message, named.length === 1 ? named[0] : undefined));
        if (intent?.kind === "supervise" && to.tokens.length < 2) return void (await takeOver(message, named[0]));
        if (intent?.kind === "join" || intent?.kind === "leave" || intent?.kind === "quiet") return void (await voiceCommand(message, intent.kind));
      }
      // Turned away only when no agent is open to them; which agent they may use is checked per agent.
      if (!access.canUseAny(requester.id, requester.member, store.agents().map((agent) => agent.id))) {
        const who = requester.id === message.author.id ? "you're" : `<@${requester.id}> is`;
        await message.reply({ content: `These are <@${ownerId}>'s agents, and ${who} not on their list. They can add people, or roles, in /agents settings.`, allowedMentions: { parse: [] } }).catch(() => {});
        return;
      }
      // Only this bot's own mentions come off the request; other agents stay in it as names.
      let text = readableRequest(message.content, new Set(to.mine), (token) => mentionName(message, token));
      if (message.author.bot) {
        const report = await collectReport(message, async () =>
          [...((await message.channel.messages.fetch({ after: message.id, limit: 50 }).catch(() => null))?.values() ?? [])].filter((other) => other.author.id === message.author.id),
        );
        const pieces = report.pieces.map((piece) => readableRequest(piece.content, new Set(), (token) => mentionName(piece as Message, token)));
        text = [text, ...pieces].filter(Boolean).join("\n\n");
        requester = { ...requester, carried: report.pieces.map((piece) => (piece as Message).id) };
        log("handoff in", { thread: message.channelId, from: message.author.username, pieces: 1 + pieces.length, chars: text.length, waitedMs: report.waitedMs, turnEnded: report.ended });
        // Its bot's newest card replies to the brief it worked on, which says which brief this answers.
        const match = await router.reportArrived(message.channelId, message.author.id, async () =>
          [...((await message.channel.messages.fetch({ limit: 50 }).catch(() => null))?.values() ?? [])]
            .filter((other) => other.author.id === message.author.id && other.embeds.length && other.reference?.messageId)
            .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
            .map((card) => card.reference!.messageId!),
        );
        if (match.drop) return void (await message.reply({ content: match.drop, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {}));
        if (match.note) text = `${text}\n\n(AgentDock: ${match.note})`;
      }
      await request(message, text, requester, named, message.author.bot ? undefined : to.tokens);
    } catch (error) {
      log("error", { thread: message.channelId, where: "message", error: error instanceof Error ? error.message : String(error) });
      console.error("Message handling failed", error);
      await message.reply("Something went wrong; the details are in my owner's log.").catch(() => {});
    } finally {
      if (reportKey) collecting.delete(reportKey);
    }
  });

  /**
   * Picks the agents for a request and hands it over: the ones mentioned by their @names, else
   * the ones it starts by naming ("codex: …"), else the thread's, else the default.
   */
  async function request(message: Message, text: string, requester: Requester, named: Agent[], team?: string[]) {
    const agents = store.agents();
    if (!agents.length) return void (await message.reply("No agents are set up on this bot yet."));
    const choice = named.length ? { providers: named.map((agent) => agent.provider), rest: text } : parseAgentChoice(text);
    const picked = (choice?.providers ?? []).map((provider) => store.agent(provider));
    const missing = choice?.providers.filter((_, index) => !picked[index]) ?? [];
    if (missing.length)
      return void (await message.reply(`I don't have ${missing.map((provider) => PROVIDER_NAMES[provider]).join(" or ")} here. I have: ${agents.map((agent) => agent.name).join(", ")}.`));
    const chosen = [...new Map(picked.filter((agent): agent is Agent => Boolean(agent)).map((agent) => [agent.id, agent])).values()];
    // The first agent named becomes the one that answers in this thread when nobody is named.
    if (chosen[0] && message.channel.isThread()) store.setSetting(`agent:${message.channelId}`, chosen[0].id);
    if (choice && !choice.rest)
      return void (await message.reply(
        message.channel.isThread()
          ? `**${chosen[0]!.name}** answers in this thread from now on.`
          : named.length
            ? `Mention it again with what you'd like **${chosen[0]!.name}** to do.`
            : `Mention me with \`${choice.providers[0]}: your request\` to have **${chosen[0]!.name}** take it.`,
      ));
    if (choice) text = choice.rest;
    if (!text) return void (await message.reply({ content: `Mention me with what you'd like done. /help shows what else you can say.` }));
    // Named agents are asked even when off, so they can say so; otherwise an agent that's on answers.
    const fallback = answeringAgent(store, message.channelId);
    if (!chosen.length && !fallback) return void (await message.reply("All of my agents are turned off right now. My owner can turn one on with `/agents enable`."));
    let targets = chosen.length ? chosen : [fallback!];
    // A person mentioning the bot without naming an agent gets one that's free here, not a turn queued behind the busy one.
    let rerouted = false;
    if (!chosen.length && !message.author.bot && message.channel.isThread() && !parseIntent(text) && router.busyIn(fallback!).includes(message.channelId)) {
      const idle = agents.find((agent) => !store.agentOff(agent.id) && access.canUse(requester.id, requester.member, agent.id) && !router.busyIn(agent).includes(message.channelId));
      if (idle) {
        targets = [idle];
        rerouted = true;
        await message
          .reply({ content: `-# **${fallback!.name}** is busy, so **${idle.name}** takes this. To wait for ${fallback!.name} instead, start with \`${fallback!.provider}:\`.`, allowedMentions: { parse: [] } })
          .catch(() => {});
      }
    }
    // Every agent named in the message works in the same thread, opened once.
    let opening: Promise<AnyThreadChannel> | undefined;
    const thread = () =>
      (opening ??= threadFor(message, takeDirectory(text).text).then(async (opened) => {
        if (chosen[0]) store.setSetting(`agent:${opened.id}`, chosen[0].id);
        await countTeam(message, opened, true).catch((error: unknown) => console.error("Counting the team failed", error));
        return opened;
      }));
    // With several agents @mentioned, the first named leads; the rest join and wait for it to hand
    // them a part, so they don't all do the same work. A phrase like "stop" goes to every one.
    const lead = team && team.length > 1 && !parseIntent(text) ? team[0]! : undefined;
    for (const [index, agent] of targets.entries()) {
      const role = aliases.role(message.guild!.id, agent.id);
      const own = new Set([`<@${client.user!.id}>`, ...(role ? [`<@&${role.id}>`] : [])]);
      if (lead && !own.has(lead)) await joinAndWait(message, agent, mentionName(message, lead) ?? "the first agent named", text, requester, thread);
      // Agents started by one message work at once: the first in the thread's folder, the rest in worktrees.
      else await router.handle(message, agent, `${text}${lead ? teamNote(team!, own, (token) => mentionName(message, token)) : ""}`, index || rerouted ? { ...requester, alongside: true } : requester, thread);
    }
  }

  /** The agents a message tags, by @name; one tagged as just its bot is this bot's answering agent, or unknown on another's. */
  function tagged(message: Message, threadId: string): Tagged[] {
    const guild = message.guild!;
    return addressing(message).tokens.map((token) => {
      const role = message.mentions.roles.get(/^<@&(\d+)>$/.exec(token)?.[1] ?? "");
      const bot = role ? (role.tags?.botId ?? (aliases.agentFor(guild.id, role.id) ? client.user!.id : aliasBot(guild, role))!) : /\d+/.exec(token)![0];
      const botName = message.mentions.users.get(bot)?.username ?? guild.members.cache.get(bot)?.user.username ?? "another bot";
      if (role && !role.tags?.botId) return { name: role.name, bot: botName, botAgents: [], unnamed: false };
      if (bot === client.user!.id) {
        const agent = answeringAgent(store, threadId);
        return { name: agent ? agentName(guild, agent) : botName, bot: botName, botAgents: store.agents().map((own) => agentName(guild, own)), unnamed: true };
      }
      const botAgents = guild.roles.cache.filter((other) => isAliasName(other.name) && aliasBot(guild, other) === bot).map((other) => other.name);
      return { name: botName, bot: botName, botAgents, unnamed: true };
    });
  }

  const agentName = (guild: Guild, agent: Agent) => aliases.role(guild.id, agent.id)?.name ?? agent.name;

  /**
   * Keeps the list of agents tagged in a thread, on the bot whose agent was tagged first. The
   * third makes that first one the supervisor; the list goes in the thread's shared note.
   * `opening`: the request the thread was opened for, so nobody came before it.
   */
  async function countTeam(message: Message, thread: AnyThreadChannel, opening = false) {
    if (message.author.bot && message.author.id !== client.user!.id) router.noteArrived(thread, message);
    const key = `team:${thread.id}`;
    const joining = tagged(message, thread.id);
    const before = store.setting(key);
    if (!joining.length || before === "[]") return;
    if (before === undefined) {
      // Only a person's tag starts a team, and only the first agent's bot keeps it.
      if (message.author.bot || !mineFirst(message)) return;
      const earlier = opening ? undefined : await thread.messages.fetch({ limit: 100, before: message.id }).catch(() => undefined);
      if (earlier?.some((other) => other.author.bot)) return void store.setSetting(key, "[]");
    }
    const team = before ? (JSON.parse(before) as string[]) : [];
    const now = joinTeam(team, joining);
    if (now.join() === team.join()) return;
    store.setSetting(key, JSON.stringify(now));
    const supervisor = router.supervisor(thread.id) ?? store.agents().find((agent) => agentName(thread.guild, agent) === now[0]);
    if (supervisor && (now.length >= SUPERVISED_FROM || router.supervisor(thread.id))) await router.supervise(thread, supervisor, now);
  }

  function mineFirst(message: Message): boolean {
    const { tokens, mine } = addressing(message);
    return tokens[0] !== undefined && tokens[0] === mine[0];
  }

  /** "@nova-codex take over": a person picks the thread's supervisor, who carries on with the note as it is. */
  async function takeOver(message: Message, named?: Agent) {
    const say = (content: string) => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
    const thread = message.channel;
    if (!thread.isThread()) return say("Say that in the thread it should supervise.");
    const agent = named ?? answeringAgent(store, thread.id);
    if (!agent || store.agentOff(agent.id) || !access.canUse(message.author.id, message.member, agent.id)) return say(`${agent ? `**${agent.name}**` : "My agent"} isn't available to you here.`);
    // Whoever worked here before: the old note's team, else the agents tagged lately.
    const recent = [...((await thread.messages.fetch({ limit: 100 }).catch(() => null))?.values() ?? [])].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const team = (await router.teamIn(thread)) ?? recent.reduce((found, other) => joinTeam(found, tagged(other, thread.id)), [] as string[]);
    const name = agentName(thread.guild, agent);
    const now = [name, ...team.filter((other) => other !== name)];
    store.setSetting(`team:${thread.id}`, JSON.stringify(now));
    await router.supervise(thread, agent, now);
    return say(`**${agent.name}** supervises this thread now, and keeps its shared note.`);
  }

  /** A helper agent joins the task's thread and says who it's waiting for; the lead's brief starts it. */
  async function joinAndWait(message: Message, agent: Agent, leadName: string, text: string, requester: Requester, thread: () => Promise<AnyThreadChannel>) {
    if (!access.canUse(requester.id, requester.member, agent.id)) {
      await message.reply({ content: `**${agent.name}** isn't open to you, so it won't join this one.`, allowedMentions: { parse: [] } }).catch(() => {});
      return;
    }
    const where = message.channel.isThread() ? message.channel : await thread();
    // The lead's name stays plain text: a bot's @mention in a thread hands work over.
    await where.send({ content: `-# **${agent.name}** is in, and starts when ${leadName} hands it a part.`, allowedMentions: { parse: [] } }).catch(() => {});
    await router.joinDirectory(where, agent, text, requester.id, (content) => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {}));
  }

  /**
   * The thread for a request made outside one. With a #tasks channel, every task is a thread
   * there: asked in #tasks, the thread starts on the message; asked anywhere else, it opens in
   * #tasks from a note linking back. Without one, the thread starts on the message. Several bots
   * mentioned at once share it: a thread on a message is unique, and for #tasks one bot (the
   * lowest ID mentioned) opens it while the rest find it by its link back.
   */
  async function threadFor(message: Message, text: string): Promise<AnyThreadChannel> {
    const name = threadTitle(text, "New task");
    const tasks = tasksChannel(message);
    if (!tasks || message.channelId === tasks.id) return pullIn(message, await threadOn(message, name));
    const opener = addressing(message).bots[0];
    if (opener && opener !== client.user!.id) {
      const found = await findTaskThread(tasks, message.url);
      if (found) return found;
    }
    // The person's words as written, pinging who they mentioned again so the task lights up for
    // them here (never @everyone, nor the asker). No bot takes a note in #tasks as a request: they
    // only take hand-offs inside threads, and each already started from the message itself.
    const note = await tasks.send({
      content: taskNote(message.author.id, message.url, message.content || text),
      allowedMentions: { parse: [], users: [...message.mentions.users.keys()].filter((id) => id !== message.author.id), roles: [...message.mentions.roles.keys()] },
    });
    const thread = await pullIn(message, await note.startThread({ name }));
    await message.reply({ content: `Started in ${thread}.`, allowedMentions: { parse: [] } }).catch(() => {});
    return thread;
  }

  /**
   * Adds whoever asked, and every person they mentioned, to the task's thread. Discord doesn't add
   * people a message mentions, so without this they'd be pinged but left outside the work.
   */
  async function pullIn(message: Message, thread: AnyThreadChannel): Promise<AnyThreadChannel> {
    const people = [message.author.id, ...message.mentions.users.filter((user) => !user.bot).keys()];
    for (const userId of new Set(people)) await thread.members.add(userId).catch(() => {});
    return thread;
  }

  async function threadOn(message: Message, name: string): Promise<AnyThreadChannel> {
    try {
      return await message.startThread({ name });
    } catch (error) {
      // Another bot mentioned in the same message got there first; its thread has the message's ID.
      for (let attempt = 0; attempt < 5; attempt++) {
        const existing = await message.guild!.channels.fetch(message.id).catch(() => null);
        if (existing?.isThread()) return existing;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      throw error;
    }
  }

  /** Waits briefly for the bot opening the #tasks thread for this request, and returns it. */
  async function findTaskThread(tasks: TextChannel, link: string): Promise<AnyThreadChannel | undefined> {
    for (let attempt = 0; attempt < 8; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      const recent = await tasks.messages.fetch({ limit: 25 }).catch(() => null);
      const note = [...(recent?.values() ?? [])].find((candidate) => candidate.content.includes(link));
      const thread = note && (await threadOf(note));
      if (thread) return thread;
    }
    return undefined;
  }

  const botsLoaded = new Map<string, number>();
  /** Reloads a server's bots, at most every few minutes, for an agent @name that's new here. */
  async function refreshBots(guild: Guild) {
    if ((botsLoaded.get(guild.id) ?? 0) > Date.now() - 5 * 60_000) return;
    botsLoaded.set(guild.id, Date.now());
    await loadBots(guild);
  }

  async function threadOf(note: Message): Promise<AnyThreadChannel | undefined> {
    if (note.thread) return note.thread;
    const channel = await note.guild!.channels.fetch(note.id).catch(() => null);
    return channel?.isThread() ? channel : undefined;
  }

  /**
   * Which agents a message addresses: every agent @mentioned, in order, so the first named leads
   * ("@nova-codex work with @robin-antigravity" starts both). `mine` are the ones that are this
   * bot's; `bots` (lowest ID first) are the bots behind them, one of which opens a shared thread.
   * `opened` says the message starts with a mention, so a Discord reply isn't read as one to us.
   */
  function addressing(message: Message): { tokens: string[]; mine: string[]; bots: string[]; opened: boolean } {
    const botOf = (token: string): string | undefined => {
      const userId = /^<@(\d+)>$/.exec(token)?.[1];
      if (userId) return message.mentions.users.get(userId)?.bot ? userId : undefined;
      const role = message.mentions.roles.get(/^<@&(\d+)>$/.exec(token)?.[1] ?? "");
      if (!role) return undefined;
      return role.tags?.botId ?? (aliases.agentFor(role.guild.id, role.id) ? client.user!.id : aliasBot(role.guild, role));
    };
    const all = [...new Set([...message.content.matchAll(/<@!?\d+>|<@&\d+>/g)].map((match) => match[0].replace("<@!", "<@")))].filter((token) => botOf(token));
    const leading = leadingMentions(message.content).filter((token) => botOf(token));
    // Every agent @mentioned starts on it, wherever in the message; the first named leads.
    const tokens = all;
    const bots = [...new Set(tokens.map((token) => botOf(token)!))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    return { tokens, mine: tokens.filter((token) => botOf(token) === client.user!.id), bots, opened: leading.length > 0 };
  }

  /** A mention as an agent should read it: "@robin", "@nova-antigravity", "#general". */
  function mentionName(message: Message, token: string): string | undefined {
    const id = /\d+/.exec(token)?.[0] ?? "";
    if (token.startsWith("<@&")) return message.mentions.roles.get(id) && `@${message.mentions.roles.get(id)!.name}`;
    if (token.startsWith("<#")) {
      const channel = message.mentions.channels.get(id);
      return channel && "name" in channel && channel.name ? `#${channel.name}` : undefined;
    }
    const user = message.mentions.users.get(id);
    return user && `@${user.username}`;
  }

  /** The server's #tasks text channel, when this bot can open threads in it. */
  function tasksChannel(message: Message): TextChannel | undefined {
    const me = message.guild?.members.me;
    const channel = message.guild ? sharedChannel(message.guild, "tasks") : undefined;
    if (!channel || !me) return undefined;
    const needed = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.CreatePublicThreads,
      PermissionFlagsBits.SendMessagesInThreads,
      PermissionFlagsBits.ReadMessageHistory,
    ];
    return channel.permissionsFor(me).has(needed) ? channel : undefined;
  }

  /**
   * Who a chain of agents in this thread works for: the person whose message to an agent started
   * it. People chatting in between without addressing an agent don't change whose access and
   * approvals apply. A #tasks thread opened from a note works for whoever the note says asked,
   * once the message it links to confirms it.
   */
  async function drivingPerson(message: Message): Promise<Requester | undefined> {
    if (!message.channel.isThread()) return undefined;
    const member = async (userId: string) => message.guild!.members.fetch(userId).catch(() => null);
    // What they asked, as an agent should read it: the goal every agent in the chain works toward.
    const said = (source: Message) => readableRequest(source.content, new Set(), (token) => mentionName(source, token));
    // shortcut: looks back 100 messages (one Discord page), so a request further back falls to the latest one; page further if busy threads miss it.
    const recent = await message.channel.messages.fetch({ limit: 100, before: message.id }).catch(() => null);
    const requests = [...(recent?.values() ?? [])].sort((a, b) => b.createdTimestamp - a.createdTimestamp).filter((other) => !other.author.bot && addressesAgent(other));
    // A bot's label names whom its agent works for; it's believed only for someone who asked an agent here.
    const claimed = message.author.bot ? labelledFor(message.content) : undefined;
    const asked = (claimed && requests.find((other) => [other.member?.displayName, other.author.displayName, other.author.username].includes(claimed))) || requests[0];
    if (asked) return { id: asked.author.id, member: asked.member ?? (await member(asked.author.id)), startedWith: said(asked) };
    const starter = await message.channel.fetchStarterMessage().catch(() => null);
    const note = starter?.author.bot ? readTaskNote(starter.content) : undefined;
    if (note) {
      const source = await client.channels.fetch(note.channelId).catch(() => null);
      const linked = source && "messages" in source ? await source.messages.fetch(note.messageId).catch(() => null) : null;
      if (linked && linked.author.id === note.userId && !linked.author.bot) return { id: note.userId, member: await member(note.userId), startedWith: said(linked) };
    }
    // A thread started on someone's message: they're the one who asked.
    return starter && !starter.author.bot ? { id: starter.author.id, member: starter.member, startedWith: said(starter) } : undefined;
  }


  /** "join" while in a voice channel brings the bot in to say when agents finish or need someone; "quiet" cuts it off; "leave" sends it away. */
  async function voiceCommand(message: Message, kind: "join" | "leave" | "quiet") {
    const say = (content: string) => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
    if (!message.guild) return say("Voice works in servers, not in DMs.");
    if (!access.canUseAny(message.author.id, message.member, store.agents().map((agent) => agent.id))) return say("You're not on the list to use my agents, so I won't join you.");
    if (kind === "leave") return say(voice.leave(message.guild.id) ? "Left the voice channel." : "I'm not in a voice channel here.");
    if (kind === "quiet") {
      if (!voice.channelIn(message.guild.id)) return say("I'm not in a voice channel here.");
      return void (voice.hush(message.guild.id) ? message.react("🤫").catch(() => {}) : say("I'm not saying anything right now."));
    }
    const channel = message.member?.voice.channel;
    if (!channel) return say("Join a voice channel first, then say `join`.");
    return say(await voice.join(channel));
  }

  /** The Skip button on a card whose agent spoke in a call: cuts that agent off, leaving others. */
  async function skipSpeech(interaction: ButtonInteraction) {
    const speaker = interaction.customId.slice(SKIP_PREFIX.length);
    const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    if (!interaction.guildId) return say("Voice works in servers, not in DMs.");
    if (!access.canUseAny(interaction.user.id, interaction.member, store.agents().map((agent) => agent.id))) return say("You're not on the list to use my agents.");
    if (!voice.skip(interaction.guildId, speaker)) return say(`${speaker} isn't saying anything right now.`);
    await interaction.deferUpdate().catch(() => {});
  }

  let stopping = false;
  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    voice.leaveAll();
    if ("close" in speech) speech.close?.();
    router.shutdown();
    watcher.stop();
    await host.close().catch(() => {});
    await client.destroy();
    store.close();
    releaseLock();
    process.exit(code);
  }
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  try {
    await client.login(settings.token);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      /disallowed intents/i.test(message)
        ? `Discord refused the Message Content setting. Run \`${agentdock("setup")}\` again, or turn on Message Content Intent on the bot's page in the developer portal.`
        : /invalid token/i.test(message)
          ? `Discord didn't accept the saved bot token. Run \`${agentdock("setup")}\` again with a new one.`
          : `Couldn't log in to Discord: ${message}`,
    );
    await shutdown(1);
  }
}
