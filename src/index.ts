import { join } from "node:path";
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  type AnyThreadChannel,
  type Guild,
  type Message,
} from "discord.js";
import { Alerts } from "./alerts.js";
import { ClaudeRunner } from "./agents/claude.js";
import { CodexAppServer, CodexRunner } from "./agents/codex.js";
import { loadConfig } from "./config.js";
import { COMMANDS, handleAutocomplete, handleCommand, type CommandContext } from "./discord/commands.js";
import { Prompts } from "./discord/prompts.js";
import { pickGuild, resolveOwner } from "./discord/identity.js";
import { ensureSetup, type GuildSetup } from "./discord/setup.js";
import { Store } from "./store.js";
import { TaskError, TaskManager } from "./tasks.js";

const config = loadConfig();
const store = new Store(join(config.DATA_DIR, "state.sqlite"));
// Both are settled once the bot connects; until then nothing is handled.
let ownerId = "";
let guild: Guild | undefined;
const isOwner = (userId: string) => ownerId !== "" && userId === ownerId;
const canUse = (userId: string) => isOwner(userId) || store.hasAccess(userId);
const prompts = new Prompts(isOwner, canUse);
const tasks = new TaskManager(
  store,
  {
    claude: new ClaudeRunner(config.CLAUDE_MODEL),
    codex: new CodexRunner(new CodexAppServer(config.CODEX_PATH), config.CODEX_MODEL),
  },
  prompts,
);
const alerts = new Alerts(store);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  allowedMentions: { parse: [] },
});

let setupPromise: Promise<GuildSetup> | undefined;
/** Runs setup once, and again after a failure or when /setup asks. */
const setup = (force = false): Promise<GuildSetup> => {
  if (!guild) return Promise.reject(new Error("The bot isn't connected to the server yet."));
  if (force || !setupPromise) {
    setupPromise = ensureSetup(guild, store);
    setupPromise.catch(() => (setupPromise = undefined));
  }
  return setupPromise;
};

const context: CommandContext = {
  store,
  tasks,
  alerts,
  get ownerId() {
    return ownerId;
  },
  defaultAgent: config.DEFAULT_AGENT,
  canUse,
  setup: () => setup(true),
};

client.once(Events.ClientReady, async (ready) => {
  try {
    ownerId = resolveOwner(config.OWNER_DISCORD_ID, await ready.application.fetch());
    guild = await ready.guilds.fetch(pickGuild(config.GUILD_ID, await ready.guilds.fetch()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await shutdown(1);
    return;
  }
  await guild.commands.set(COMMANDS);
  const { tasks: tasksChannel } = await setup().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    return { tasks: undefined };
  });
  // Turns cut off by the last shutdown can't resume mid-way; say so where they were running.
  for (const threadId of store.interruptedTasks()) {
    store.setTaskStatus(threadId, "stopped");
    const thread = await client.channels.fetch(threadId).catch(() => null);
    if (thread?.isThread())
      await thread.send("-# The bot restarted while this was running. Mention me to continue.").catch(() => {});
  }
  console.log(`Ready as ${ready.user.tag} in ${guild.name} (owner: ${ownerId})${tasksChannel ? `, tasks in #${tasksChannel.name}` : ""}.`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!guild || interaction.guildId !== guild.id) return;
  try {
    if (await prompts.handle(interaction)) return;
    if (interaction.isAutocomplete()) await handleAutocomplete(interaction, context);
    else if (interaction.isChatInputCommand()) await handleCommand(interaction, context);
  } catch (error) {
    console.error("Interaction failed", error);
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !guild || message.guildId !== guild.id || !client.user) return;
  if (!message.mentions.users.has(client.user.id) || !message.channel.isThread()) return;
  const thread = message.channel;
  if (!canUse(message.author.id)) {
    await message.reply("You don't have access to these agents. Ask the owner for /access grant.").catch(() => {});
    return;
  }
  const text = message.content.replace(new RegExp(`<@!?${client.user.id}>`, "g"), "").trim();
  try {
    if (store.task(thread.id)) {
      if (!text) return;
      await tasks.followUp(thread, message, text);
    } else {
      await adoptPost(thread, message, text);
    }
  } catch (error) {
    await message.reply(error instanceof TaskError ? error.message : "Something went wrong; the details are in the bot's log.").catch(() => {});
    if (!(error instanceof TaskError)) console.error("Message handling failed", error);
  }
});

/** A new post in the #tasks forum that mentions the bot becomes a task. */
async function adoptPost(thread: AnyThreadChannel, message: Message, text: string) {
  const { tasks: tasksChannel } = await setup();
  if (thread.parentId !== tasksChannel.id || tasksChannel.type !== ChannelType.GuildForum) return;
  const starter = await thread.fetchStarterMessage().catch(() => null);
  const prompt = [starter && starter.id !== message.id ? starter.content : "", text].filter(Boolean).join("\n\n");
  if (!prompt) return;
  const workspaces = store.workspaces();
  if (workspaces.length !== 1) {
    await message.reply(
      workspaces.length
        ? "There's more than one workspace, so start this with `/task start` and pick one."
        : "Add a workspace first: `/workspace add name:api path:~/code/api`.",
    );
    return;
  }
  await tasks.adopt(thread, message.author.id, config.DEFAULT_AGENT, workspaces[0]!.alias, prompt);
}

let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  await tasks.shutdown().catch(() => {});
  await client.destroy();
  store.close();
  process.exit(code);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await client.login(config.DISCORD_TOKEN);
