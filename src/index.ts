import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { Client, Events, GatewayIntentBits, type Guild } from "discord.js";
import { Access } from "./access.js";
import { Alerts, RepoWatcher } from "./alerts.js";
import { ClaudeRunner } from "./agents/claude.js";
import { antigravitySignedIn, AntigravityRunner, findAntigravity } from "./agents/antigravity.js";
import { CodexAppServer, CodexRunner } from "./agents/codex.js";
import type { AgentRunner, Provider } from "./agents/types.js";
import { loadConfig } from "./config.js";
import { COMMANDS, handleAutocomplete, handleCommand, type CommandContext } from "./discord/commands.js";
import { AgentsPanel } from "./discord/panel.js";
import { pickGuild, resolveOwner } from "./discord/identity.js";
import { Prompts } from "./discord/prompts.js";
import { ensureSetup, type GuildSetup } from "./discord/setup.js";
import { Voices } from "./discord/voices.js";
import { LocalHost } from "./hosts/local.js";
import { DeviceServer } from "./hosts/remote.js";
import { acquireLock } from "./lock.js";
import { Projects } from "./projects.js";
import { Registry } from "./registry.js";
import { Router } from "./router.js";
import { LOCAL_DEVICE, Store, type Agent } from "./store.js";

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

const localRunners: Partial<Record<Provider, AgentRunner>> = {};
if (config.LOCAL_AGENTS.includes("claude")) localRunners.claude = new ClaudeRunner(config.CLAUDE_MODEL);
if (config.LOCAL_AGENTS.includes("codex"))
  localRunners.codex = new CodexRunner(new CodexAppServer(config.CODEX_PATH), config.CODEX_MODEL);
if (config.LOCAL_AGENTS.includes("antigravity")) {
  const runtime = findAntigravity(config.ANTIGRAVITY_PATH);
  if (!runtime) console.warn("Antigravity isn't installed here. Run `node bin/agentdock.mjs install antigravity`.");
  else if (!antigravitySignedIn()) console.warn("Antigravity isn't signed in here. Run `node bin/agentdock.mjs login antigravity`.");
  localRunners.antigravity = new AntigravityRunner(runtime);
}
const localHost = new LocalHost(localRunners, new Projects(config.PROJECTS_DIR));

const registry = new Registry(store, () => guild);
const devices = new DeviceServer(store, (machine) => registry.register(machine));
const host = (deviceId: string) => (deviceId === LOCAL_DEVICE ? localHost : devices.hosts.get(deviceId));
const prompts = new Prompts();
const router = new Router(store, host, prompts, access, new Voices(store));
const alerts = new Alerts(store);
const GITHUB_AVATAR = "https://github.githubassets.com/images/modules/logos_page/GitHub-Mark.png";
// Watched repos post through the same #alerts webhook GitHub uses, under GitHub's name.
const watcher = new RepoWatcher(store, async (embeds) => {
  const { alerts: channel } = await setup();
  await (await alerts.webhook(channel)).send({ username: "GitHub", avatarURL: GITHUB_AVATAR, embeds, allowedMentions: { parse: [] } });
});

const client = new Client({
  // Message content lets AgentDock see @agent role mentions and pass the thread to agents as context.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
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

const serverUrl = config.PUBLIC_URL
  ? `${config.PUBLIC_URL.replace(/^http/, "ws").replace(/\/+$/, "")}/connect`
  : `ws://localhost:${config.PORT}/connect`;
const connectCommand = config.CONNECT_COMMAND ?? `node ${resolve("bin/agentdock.mjs")}`;

const context: CommandContext = {
  store,
  router,
  registry,
  devices,
  alerts,
  access,
  connectLine: (code) => `${connectCommand} connect ${code} --server ${serverUrl}`,
  reachable: config.PUBLIC_URL !== undefined,
  online: (agent: Agent) => host(agent.deviceId)?.online ?? false,
  setup,
};

const panel = new AgentsPanel(context);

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
  await registry.ensureRoles().catch((error: unknown) => console.error("Couldn't check agent roles", error));
  if (localHost.providers.length)
    await registry
      .register({ deviceId: LOCAL_DEVICE, ownerId, label: hostname(), providers: localHost.providers })
      .catch((error: unknown) => console.error("Couldn't add AgentDock's own agents", error));
  // Turns cut off by the last shutdown can't resume mid-way; say so where they were running.
  for (const session of store.interruptedSessions()) {
    store.saveSession({ ...session, status: "stopped" });
    const agent = store.agent(session.agentId);
    const thread = await client.channels.fetch(session.threadId).catch(() => null);
    if (thread?.isThread() && agent)
      await thread.send(`-# AgentDock restarted while **${agent.name}** was working. Ping it to continue.`).catch(() => {});
  }
  watcher.start();
  // Listing models can mean starting an agent's CLI, longer than Discord waits for autocomplete.
  for (const agent of store.agents()) void router.models(agent).catch(() => {});
  try {
    const port = await devices.listen(config.PORT, config.HOST);
    console.log(`Connectors can reach AgentDock at ${serverUrl} (listening on ${config.HOST}:${port}).`);
  } catch (error) {
    console.error(`Couldn't listen for connectors on ${config.HOST}:${config.PORT}: ${error instanceof Error ? error.message : error}`);
  }
  const names = store.agents().map((agent) => agent.name);
  console.log(
    `Ready as ${ready.user.tag} in ${guild.name} (owner: ${ownerId})${tasksChannel ? `, tasks in #${tasksChannel.name}` : ""}. Agents: ${names.join(", ") || "none"}.`,
  );
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!guild || interaction.guildId !== guild.id) return;
  try {
    if ((await prompts.handle(interaction)) || (await panel.handle(interaction)) || (await router.handlePicker(interaction))) return;
    if (interaction.isAutocomplete()) await handleAutocomplete(interaction, context);
    else if (interaction.isChatInputCommand()) await handleCommand(interaction, context, panel);
  } catch (error) {
    console.error("Interaction failed", error);
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || message.webhookId || !guild || message.guildId !== guild.id || !client.user) return;
  const agents = message.mentions.roles.map((role) => store.agentByRole(role.id)).filter((agent) => agent !== undefined);
  // A plain reply in a thread may be someone answering an agent's question or approval card.
  if (!agents.length && message.channel.isThread() && (await prompts.answer(message).catch(() => false))) return;
  const mentionsBot = message.mentions.users.has(client.user.id);
  if (!agents.length && !mentionsBot) return;
  if (!access.canUse(message.author.id, message.member)) {
    await message.reply("You need the AgentDock User role to use AgentDock's agents.").catch(() => {});
    return;
  }
  const text = message.content.replace(/<@[!&]?\d+>/g, "").trim();
  try {
    if (!text) return;
    if (!(await router.handle(message, agents, text, (await setup()).tasks))) {
      const yours = store.agents().filter((agent) => agent.ownerId === message.author.id || agent.shared);
      const list = yours.length ? yours.map((agent) => `<@&${agent.roleId}>`).join(", ") : "none yet: connect yours with `/agents connect`";
      await message.reply({ content: `Ping an agent rather than me. Yours and agents shared with everyone: ${list}`, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    console.error("Message handling failed", error);
    await message.reply("Something went wrong; the details are in AgentDock's log.").catch(() => {});
  }
});

let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  router.shutdown();
  watcher.stop();
  await localHost.close().catch(() => {});
  await devices.close().catch(() => {});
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
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    /disallowed intents/i.test(message)
      ? "Turn on Message Content Intent: Discord developer portal > your AgentDock app > Bot > Privileged Gateway Intents, then start again."
      : `Couldn't log in to Discord: ${message}`,
  );
  await shutdown(1);
}
