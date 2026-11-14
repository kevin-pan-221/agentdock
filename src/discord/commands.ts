import {
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Access } from "../access.js";
import { AlertError, type Alerts } from "../alerts.js";
import type { DeviceServer } from "../hosts/remote.js";
import type { Registry } from "../registry.js";
import type { Router } from "../router.js";
import { LOCAL_DEVICE, type Agent, type Store } from "../store.js";
import type { AgentsPanel } from "./panel.js";
import type { GuildSetup } from "./setup.js";

export const COMMANDS = [
  new SlashCommandBuilder().setName("agents").setDescription("Your agents: connect a machine, see what they're doing, change their settings"),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("The agents in this thread, every agent at work, or one agent")
    .addStringOption((option) => option.setName("agent").setDescription("One agent; leave empty for this thread").setAutocomplete(true)),
  new SlashCommandBuilder().setName("stop").setDescription("Stop the agents working in this thread"),
  new SlashCommandBuilder().setName("help").setDescription("What you can say to agents"),
  new SlashCommandBuilder()
    .setName("alerts")
    .setDescription("GitHub pull request alerts in #alerts (owner only)")
    .addSubcommand((sub) =>
      sub
        .setName("connect")
        .setDescription("Post a repository's pull request activity to #alerts")
        .addStringOption((option) => option.setName("repo").setDescription("GitHub link or owner/name").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("disconnect")
        .setDescription("Stop alerts for a repository")
        .addStringOption((option) => option.setName("repo").setDescription("owner/name").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List connected repositories")),
].map((command) => command.toJSON());

export interface CommandContext {
  store: Store;
  router: Router;
  registry: Registry;
  devices: DeviceServer;
  alerts: Alerts;
  access: Access;
  /** The command someone runs to connect a machine with this pairing code. */
  connectLine(code: string): string;
  /** False when other machines can't reach AgentDock yet (no PUBLIC_URL). */
  reachable: boolean;
  online(agent: Agent): boolean;
  setup(): Promise<GuildSetup>;
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, context: CommandContext) {
  const typed = interaction.options.getFocused().toLowerCase();
  const names =
    interaction.commandName === "alerts" ? context.alerts.repos().map(({ repo }) => repo) : context.store.agents().map((agent) => agent.name);
  await interaction.respond(
    names
      .filter((name) => name.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((name) => ({ name, value: name })),
  );
}

export const HELP = [
  "**Talk to agents like people.** Ping one anywhere, e.g. `@bub fix the flaky login test`. It answers in a #tasks post; ping it again there to follow up.",
  "",
  "**Things you can say**",
  "- `@bub stop`: stop it",
  "- `@bub status` or `@bub what are you doing?`: progress, while it's working",
  "- `@bub work in shieldy`: switch which directory it works in, in this post",
  "- `@bub new directory my-app`: make an empty directory and work there",
  "- `@bub switch directory`: pick from a list",
  "- Answer its questions and approvals by replying in the post: `yes`, `no`, `always`, an option's number, or your own words",
  "- Ping two agents in one post to have them work together, e.g. `@bub build it, then @claude review it`",
  "",
  "**Commands**",
  "- `/agents`: connect your machine's agents, see what they're doing, and change model, permissions and sharing",
  "- `/status`: who's working, here or anywhere",
  "- `/stop`: stop the agents in this post",
].join("\n");

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext, panel: AgentsPanel) {
  const userId = interaction.user.id;
  const ownerOnly = interaction.commandName === "alerts";
  if (ownerOnly ? !context.access.isOwner(userId) : !context.access.canUse(userId, interaction.member)) {
    const { role } = await context.setup().catch(() => ({ role: undefined }));
    await reply(
      interaction,
      ownerOnly ? "Only the bot's owner can do that." : `You need the ${role ? `<@&${role.id}>` : "AgentDock User"} role to use AgentDock.`,
    );
    return;
  }
  try {
    switch (interaction.commandName) {
      case "agents":
        return await panel.open(interaction);
      case "help":
        return reply(interaction, HELP);
      case "stop": {
        const stopped = context.router.stop(interaction.channelId, userId);
        if (!stopped.length) return reply(interaction, "Nothing you can stop is running here.");
        return await interaction.reply({ content: `Stopping ${stopped.join(", ")}… (<@${userId}>)`, allowedMentions: { parse: [] } });
      }
      case "status": {
        const name = interaction.options.getString("agent");
        if (name) {
          const agent = context.store.agents().find((candidate) => candidate.name === name);
          if (!agent) return reply(interaction, `There's no agent called **${name}**.`);
          const machine = agent.deviceId === LOCAL_DEVICE ? "AgentDock's machine" : (context.store.device(agent.deviceId)?.label ?? "a connected machine");
          return reply(interaction, context.router.agentStatus(agent, machine));
        }
        const lines = context.router.status(interaction.channelId);
        if (lines.length) return reply(interaction, lines.join("\n"));
        const running = context.router.running();
        return reply(interaction, running.length ? running.map((id) => `- <#${id}>`).join("\n") : "No agents are working right now.");
      }
      case "alerts":
        return await alertsCommand(interaction, context);
    }
  } catch (error) {
    const known = error instanceof AlertError;
    if (!known) console.error(`/${interaction.commandName} failed`, error);
    await reply(interaction, known ? error.message : "Something went wrong; the details are in AgentDock's log.");
  }
}





async function alertsCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  if (sub === "list") {
    const repos = context.alerts.repos();
    const how = { webhook: "instant (webhook)", watching: "watched, every ~2 minutes" };
    return reply(interaction, repos.length ? repos.map(({ repo, how: kind }) => `- \`${repo}\` · ${how[kind]}`).join("\n") : "No repositories connected.");
  }
  const repo = interaction.options.getString("repo", true).trim();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (sub === "connect") {
    const { alerts } = await context.setup();
    const result = await context.alerts.connect(repo, alerts);
    if (result.outcome === "already")
      return interaction.editReply(`\`${result.repo}\` is already connected${result.how === "watching" ? " (watched)" : ""}.`);
    if (result.outcome === "connected") return interaction.editReply(`Pull request activity from \`${result.repo}\` will appear in ${alerts} right away.`);
    // The payload URL can post into #alerts, so it only ever goes to the owner, privately.
    const watching = result.outcome === "watching";
    return interaction.editReply(
      [
        watching
          ? `Watching \`${result.repo}\`: new pull requests, merges, reviews and review comments show up in ${alerts} within a few minutes. (A webhook would be instant, but ${result.reason.replace(/^GitHub said no: /, "").replace(/\.$/, "")}.)`
          : `I couldn't add it for you. ${result.reason}`,
        "",
        watching ? `-# For instant alerts instead, an admin of \`${result.repo}\` can add a webhook:` : `Add it yourself in a minute, as an admin of \`${result.repo}\`:`,
        `1. Open ${result.settingsUrl}`,
        "2. **Payload URL:**",
        "```",
        result.payloadUrl,
        "```",
        "3. **Content type:** `application/json`",
        "4. **Which events:** *Let me select individual events* → **Pull requests**, **Pull request reviews**, **Pull request review comments** (or *Send me everything*)",
        "5. **Add webhook**",
        watching
          ? "-# Then run /alerts disconnect for this repo, so its activity isn't posted twice. Keep the URL private: anyone with it can post there."
          : `-# Activity then shows up in ${alerts}. Keep the URL private: anyone with it can post there. Hooks added this way don't appear in /alerts list; remove them in the same GitHub settings page.`,
      ].join("\n"),
    );
  }
  const removed = await context.alerts.disconnect(repo);
  return interaction.editReply(removed ? `Disconnected \`${repo}\`.` : `\`${repo}\` wasn't connected.`);
}

async function reply(interaction: ChatInputCommandInteraction, content: string) {
  const options = { content, allowedMentions: { parse: [] as [] } };
  if (interaction.deferred || interaction.replied) await interaction.editReply(options);
  else await interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
}
