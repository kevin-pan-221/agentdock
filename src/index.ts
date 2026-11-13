import { join } from "node:path";
import { Client, Events, GatewayIntentBits, type AnyThreadChannel, type Guild } from "discord.js";
import { Access } from "./access.js";
import { Alerts } from "./alerts.js";
import { ClaudeRunner } from "./agents/claude.js";
import { CodexAppServer, CodexRunner } from "./agents/codex.js";
import { loadConfig } from "./config.js";
import { COMMANDS, handleAutocomplete, handleCommand, type CommandContext } from "./discord/commands.js";
import { Prompts } from "./discord/prompts.js";
import { pickGuild, resolveOwner } from "./discord/identity.js";
import { ensureSetup, type GuildSetup } from "./discord/setup.js";
import { acquireLock } from "./lock.js";
import { Projects } from "./projects.js";
import { Store } from "./store.js";
import { TaskError, TaskManager } from "./tasks.js";

const config = loadConfig();
const releaseLock = (() => {
  try {
    return acquireLock(config.DATA_DIR);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
})();
const store = new Store(join(config.DATA_DIR, "state.sqlite"));
// Both are settled once the bot connects; until then nothing is handled.
let ownerId = "";
let guild: Guild | undefined;
const access = new Access(() => ownerId, () => store.setting("roleId"));
const prompts = new Prompts(access);
const tasks = new TaskManager(
  store,
  {
    claude: new ClaudeRunner(config.CLAUDE_MODEL),
    codex: new CodexRunner(new CodexAppServer(config.CODEX_PATH), config.CODEX_MODEL),
  },
  prompts,
  new Projects(config.PROJECTS_DIR),
  access,
  config.DEFAULT_AGENT,
);
const alerts = new Alerts(store);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  allowedMentions: { parse: [] },
});

let setupPromise: Promise<GuildSetup> | undefined;
/** Runs setup once, and again if it failed. */
const setup = (): Promise<GuildSetup> => {
  if (!guild) return Promise.reject(new Error("The bot isn't connected to the server yet."));
  if (!setupPromise) {
    setupPromise = ensureSetup(guild, store);
    setupPromise.catch(() => (setupPromise = undefined));
  }
  return setupPromise;
};

const context: CommandContext = {
  store,
  tasks,
  alerts,
  access,
  setup,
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
    if ((await prompts.handle(interaction)) || (await tasks.handleCard(interaction))) return;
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
  if (!access.canUse(message.author.id, message.member)) {
    await message.reply("You need the AgentDock User role to use these agents.").catch(() => {});
    return;
  }
  const text = message.content.replace(new RegExp(`<@!?${client.user.id}>`, "g"), "").trim();
  try {
    if (!store.task(thread.id)) {
      if (!(await isUserPost(thread))) return;
      await tasks.attach(thread);
    }
    if (text) await tasks.prompt(thread, message, text);
  } catch (error) {
    await message.reply(error instanceof TaskError ? error.message : "Something went wrong; the details are in the bot's log.").catch(() => {});
    if (!(error instanceof TaskError)) console.error("Message handling failed", error);
  }
});

/** Someone made a post in the #tasks forum themselves (posts from /task are already tasks). */
async function isUserPost(thread: AnyThreadChannel): Promise<boolean> {
  const { tasks: tasksChannel } = await setup();
  return thread.parentId === tasksChannel.id && thread.ownerId !== client.user?.id;
}

client.on(Events.ThreadCreate, async (thread, newlyCreated) => {
  if (!newlyCreated || !guild || thread.guildId !== guild.id) return;
  try {
    if (await isUserPost(thread)) await tasks.attach(thread);
  } catch (error) {
    console.error("Couldn't set up a new post", error);
  }
});

let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  await tasks.shutdown().catch(() => {});
  await client.destroy();
  store.close();
  releaseLock();
  process.exit(code);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await client.login(config.DISCORD_TOKEN);
