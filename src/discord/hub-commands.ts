import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction } from "discord.js";
import { AlertError, type Alerts } from "../alerts.js";
import type { GuildSetup } from "./setup.js";

export const HUB_COMMANDS = [
  new SlashCommandBuilder().setName("setup").setDescription("Get your own agent bot: step-by-step, takes a few minutes"),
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

export interface HubContext {
  alerts: Alerts;
  isOwner(userId: string): boolean;
  /** How people run the AgentDock command line, e.g. `npx @you/agentdock`. */
  command: string;
  setup(): Promise<GuildSetup>;
}

/** The walkthrough for getting your own bot. The token never comes near Discord. */
export function onboarding(command: string): string {
  return [
    "**Get your own agent bot** — it runs on your machine, with the Claude Code, Codex or Antigravity you're signed in to there.",
    "",
    "1. Open <https://discord.com/developers/applications> and click **New Application**. Its name is what people will @mention, e.g. *amy-agents*.",
    "2. Go to **Bot**, click **Reset Token**, and copy the token. Keep it secret: don't paste it here or anywhere in Discord.",
    "3. On your machine, in the folder that holds your repos, run:",
    "```",
    `${command} setup`,
    "```",
    "   It asks for the token, finds your agents, and prints an invite link.",
    "4. Open the invite link to add your bot here. That needs the Manage Server permission, so send the link to an admin if you don't have it.",
    "5. Start it:",
    "```",
    `${command} start`,
    "```",
    "6. Mention your bot with what you want done. `/agents` on your bot picks the roles and people who may use it, and each agent's model and permissions.",
    "",
    "-# Your bot only works while that command is running on your machine. Nothing goes through me.",
  ].join("\n");
}

export async function handleHubAutocomplete(interaction: AutocompleteInteraction, context: HubContext) {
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

export async function handleHubCommand(interaction: ChatInputCommandInteraction, context: HubContext) {
  try {
    if (interaction.commandName === "setup") return await reply(interaction, onboarding(context.command));
    if (interaction.commandName === "alerts") {
      if (!context.isOwner(interaction.user.id)) return await reply(interaction, "Only this bot's owner can manage alerts.");
      return await alertsCommand(interaction, context);
    }
  } catch (error) {
    const known = error instanceof AlertError;
    if (!known) console.error(`/${interaction.commandName} failed`, error);
    await reply(interaction, known ? error.message : "Something went wrong; the details are in AgentDock's log.");
  }
}

async function alertsCommand(interaction: ChatInputCommandInteraction, context: HubContext) {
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
