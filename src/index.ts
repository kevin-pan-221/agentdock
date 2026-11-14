import { join, resolve } from "node:path";
import { Client, Events, GatewayIntentBits, type Guild } from "discord.js";
import { Alerts, RepoWatcher } from "./alerts.js";
import { loadConfig } from "./config.js";
import { HUB_COMMANDS, handleHubAutocomplete, handleHubCommand, type HubContext } from "./discord/hub-commands.js";
import { pickGuild, resolveOwner } from "./discord/identity.js";
import { ensureSetup, type GuildSetup } from "./discord/setup.js";
import { acquireLock } from "./lock.js";
import { Store } from "./store.js";

/**
 * The server's AgentDock bot. It doesn't run agents or carry their messages: people's own bots
 * do that from their machines. This one walks people through getting a bot (/setup), keeps the
 * shared #tasks and #alerts channels, and posts GitHub pull request alerts.
 */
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
let ownerId = "";
let guild: Guild | undefined;

const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });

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

const alerts = new Alerts(store);
const GITHUB_AVATAR = "https://github.githubassets.com/images/modules/logos_page/GitHub-Mark.png";
// Watched repos post through the same #alerts webhook GitHub uses, under GitHub's name.
const watcher = new RepoWatcher(store, async (embeds) => {
  const { alerts: channel } = await setup();
  await (await alerts.webhook(channel)).send({ username: "GitHub", avatarURL: GITHUB_AVATAR, embeds, allowedMentions: { parse: [] } });
});

const context: HubContext = {
  alerts,
  isOwner: (userId) => ownerId !== "" && userId === ownerId,
  command: config.AGENTDOCK_COMMAND ?? `node ${resolve("bin/agentdock.mjs")}`,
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
  await guild.commands.set(HUB_COMMANDS);
  await setup().catch((error: unknown) => console.error(error instanceof Error ? error.message : error));
  watcher.start();
  console.log(`Ready as ${ready.user.tag} in ${guild.name} (owner: ${ownerId}). /setup walks people through getting their own agent bot.`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!guild || interaction.guildId !== guild.id) return;
  try {
    if (interaction.isAutocomplete()) await handleHubAutocomplete(interaction, context);
    else if (interaction.isChatInputCommand()) await handleHubCommand(interaction, context);
  } catch (error) {
    console.error("Interaction failed", error);
  }
});

let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  watcher.stop();
  await client.destroy();
  store.close();
  releaseLock();
  process.exit(code);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

try {
  await client.login(config.DISCORD_TOKEN);
} catch (error) {
  console.error(`Couldn't log in to Discord: ${error instanceof Error ? error.message : String(error)}`);
  await shutdown(1);
}
