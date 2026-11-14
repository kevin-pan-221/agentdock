import { join } from "node:path";
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  type Guild,
  type Message,
} from "discord.js";
import { Access } from "./access.js";
import { antigravitySignedIn, AntigravityRunner, findAntigravity } from "./agents/antigravity.js";
import { ClaudeRunner } from "./agents/claude.js";
import { CodexAppServer, CodexRunner } from "./agents/codex.js";
import { PROVIDER_NAMES, type AgentRunner, type Ceiling, type Provider } from "./agents/types.js";
import { COMMANDS, handleCommand, type CommandContext } from "./discord/commands.js";
import { resolveOwner } from "./discord/identity.js";
import { AgentsPanel, defaultAgent } from "./discord/panel.js";
import { Prompts } from "./discord/prompts.js";
import type { TasksChannel } from "./discord/setup.js";
import { LocalHost } from "./hosts/local.js";
import { parseAgentChoice } from "./intents.js";
import { acquireLock } from "./lock.js";
import { Projects } from "./projects.js";
import { Router } from "./router.js";
import { Store } from "./store.js";

export interface BotSettings {
  token: string;
  /** Folder holding the owner's repos; each folder in it is a directory agents can work in. */
  projectsDir: string;
  agents: Provider[];
  codexPath: string;
  antigravityPath?: string;
  /** The most agents may do on this machine, whatever is approved in Discord. */
  allows?: Ceiling;
}

/** Other bots may hand work over this many times in a row before a person has to step in. */
const MAX_HANDOFFS = 3;
/** A bot that mentions this one is usually still posting the rest of its reply. */
const HANDOFF_SETTLE_MS = 4_000;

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
  const store = new Store(join(home, "state.sqlite"));
  let ownerId = "";
  const access = new Access(() => ownerId, store);

  const runners: Partial<Record<Provider, AgentRunner>> = {};
  if (settings.agents.includes("claude")) runners.claude = new ClaudeRunner(undefined);
  if (settings.agents.includes("codex")) runners.codex = new CodexRunner(new CodexAppServer(settings.codexPath), undefined);
  if (settings.agents.includes("antigravity")) {
    const runtime = findAntigravity(settings.antigravityPath);
    if (!runtime) console.warn("Antigravity isn't installed here. Run `agentdock install antigravity`.");
    else if (!antigravitySignedIn()) console.warn("Antigravity isn't signed in here. Run `agentdock login antigravity`.");
    runners.antigravity = new AntigravityRunner(runtime);
  }
  const host = new LocalHost(runners, new Projects(settings.projectsDir), settings.allows ?? "full");

  const client = new Client({
    // Message content lets the bot read replies to its questions and the thread it's asked about.
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    allowedMentions: { parse: [] },
  });
  const me = () => (client.user ? `<@${client.user.id}>` : "me");
  const prompts = new Prompts();
  const router = new Router(store, host, prompts, access, me);
  const context: CommandContext = { store, router, access, ownerId: () => ownerId, me };
  const panel = new AgentsPanel(context);
  const handoffs = new Map<string, number>();

  client.once(Events.ClientReady, async (ready) => {
    try {
      ownerId = resolveOwner(undefined, await ready.application.fetch());
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      return shutdown(1);
    }
    // Keep the agents list in step with what this machine was set up to share.
    for (const agent of store.agents()) if (!host.providers.includes(agent.provider)) store.removeAgent(agent.id);
    for (const provider of host.providers) {
      const existing = store.agent(provider);
      store.saveAgent({ id: provider, ownerId, provider, name: PROVIDER_NAMES[provider], permission: existing?.permission ?? "ask", model: existing?.model ?? null });
    }
    await ready.application.commands.set(COMMANDS);
    // Turns cut off by the last shutdown can't resume mid-way; say so where they were running.
    for (const session of store.interruptedSessions()) {
      store.saveSession({ ...session, status: "stopped" });
      const thread = await client.channels.fetch(session.threadId).catch(() => null);
      if (thread?.isThread()) await thread.send("-# I restarted while working here. Mention me to continue.").catch(() => {});
    }
    // Listing models can mean starting an agent's CLI, so have them ready for /agents.
    for (const agent of store.agents()) void router.models(agent).catch(() => {});
    const guilds = [...ready.guilds.cache.values()].map((guild) => guild.name);
    console.log(
      `Ready as ${ready.user.tag}: ${store.agents().map((agent) => agent.name).join(", ") || "no agents"}, in ${guilds.join(", ") || "no servers yet (use the invite link from `agentdock setup`)"}.`,
    );
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if ((await prompts.handle(interaction)) || (await panel.handle(interaction)) || (await router.handlePicker(interaction))) return;
      if (interaction.isChatInputCommand()) await handleCommand(interaction, context, panel);
    } catch (error) {
      console.error("Interaction failed", error);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    if (!message.guild || !client.user || message.author.id === client.user.id || message.webhookId) return;
    const mentioned = message.mentions.users.has(client.user.id);
    try {
      if (message.author.bot) {
        // Another person's agent bot handing work over: only bots the owner allowed, and only so
        // many times in a row, so two bots can't keep each other going.
        if (!mentioned || !access.bots.includes(message.author.id)) return;
        const count = (handoffs.get(message.channelId) ?? 0) + 1;
        handoffs.set(message.channelId, count);
        if (count > MAX_HANDOFFS) {
          if (count === MAX_HANDOFFS + 1)
            await message.reply(`-# The agents have handed off ${MAX_HANDOFFS} times in a row here. Someone needs to mention me to go on.`).catch(() => {});
          return;
        }
      } else {
        handoffs.delete(message.channelId);
        // A plain reply in a thread may be someone answering a question or approval card.
        if (!mentioned) return void (message.channel.isThread() && (await prompts.answer(message)));
        if (!access.canUse(message.author.id, message.member)) {
          await message.reply(`These are <@${ownerId}>'s agents, and you're not on their list. They can add you, or one of your roles, in /agents.`).catch(() => {});
          return;
        }
      }
      let text = message.content.replaceAll(new RegExp(`<@!?${client.user.id}>`, "g"), "").trim();
      if (message.author.bot) text = await restOfReply(message, text);
      await request(message, text);
    } catch (error) {
      console.error("Message handling failed", error);
      await message.reply("Something went wrong; the details are in my owner's log.").catch(() => {});
    }
  });

  /** Picks the agent for a request (the thread's, or the default) and hands it over. */
  async function request(message: Message, text: string) {
    const agents = store.agents();
    if (!agents.length) return void (await message.reply("No agents are set up on this bot yet."));
    const threadKey = `agent:${message.channelId}`;
    const choice = parseAgentChoice(text);
    if (choice) {
      const picked = store.agent(choice.provider);
      if (!picked) return void (await message.reply(`I don't have ${PROVIDER_NAMES[choice.provider]} here. I have: ${agents.map((agent) => agent.name).join(", ")}.`));
      if (message.channel.isThread()) store.setSetting(threadKey, picked.id);
      if (!choice.rest)
        return void (await message.reply(
          message.channel.isThread() ? `**${picked.name}** answers in this thread from now on.` : `Mention me with \`${choice.provider}: your request\` to have **${picked.name}** take it.`,
        ));
      text = choice.rest;
      return router.handle(message, picked, text, tasksChannel(message.guild!), (threadId) => store.setSetting(`agent:${threadId}`, picked.id));
    }
    if (!text) return void (await message.reply({ content: `Mention me with what you'd like done. /help shows what else you can say.` }));
    const agent = store.agent(store.setting(threadKey) ?? "") ?? defaultAgent(store.setting("defaultAgent"), agents)!;
    await router.handle(message, agent, text, tasksChannel(message.guild!));
  }

  /** The server's #tasks channel, when there is one this bot can post in. */
  function tasksChannel(guild: Guild): TasksChannel | undefined {
    const self = guild.members.me;
    const channel = guild.channels.cache.find(
      (candidate): candidate is TasksChannel =>
        candidate.name === "tasks" && (candidate.type === ChannelType.GuildForum || candidate.type === ChannelType.GuildText),
    );
    if (!channel || !self) return undefined;
    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.CreatePublicThreads];
    return channel.permissionsFor(self).has(needed) ? channel : undefined;
  }

  /**
   * Agents post long replies as several messages, and the mention is in just one of them. Waits
   * a moment, then adds what the same bot posted after it, so the whole reply comes along.
   */
  async function restOfReply(message: Message, text: string): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, HANDOFF_SETTLE_MS));
    const later = await message.channel.messages.fetch({ after: message.id, limit: 20 }).catch(() => null);
    const rest = [...(later?.values() ?? [])]
      .filter((other) => other.author.id === message.author.id && other.content.trim())
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((other) => other.content);
    return [text, ...rest].filter(Boolean).join("\n\n");
  }

  let stopping = false;
  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    router.shutdown();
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
        ? "Discord refused the Message Content setting. Run `agentdock setup` again, or turn on Message Content Intent on the bot's page in the developer portal."
        : /invalid token/i.test(message)
          ? "Discord didn't accept the saved bot token. Run `agentdock setup` again with a new one."
          : `Couldn't log in to Discord: ${message}`,
    );
    await shutdown(1);
  }
}
