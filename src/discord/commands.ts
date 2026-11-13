import {
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Access } from "../access.js";
import { AlertError, type Alerts } from "../alerts.js";
import { PROVIDER_NAMES } from "../agents/types.js";
import type { Store } from "../store.js";
import { TaskError, type TaskManager } from "../tasks.js";
import type { GuildSetup } from "./setup.js";

export const COMMANDS = [
  new SlashCommandBuilder()
    .setName("task")
    .setDescription("Open a new task thread; pick a project and agent there")
    .addStringOption((option) => option.setName("title").setDescription("Optional; otherwise named after your first message")),
  new SlashCommandBuilder().setName("stop").setDescription("Stop the agent working in this task"),
  new SlashCommandBuilder().setName("status").setDescription("Show this task, or every task that's running"),
  new SlashCommandBuilder()
    .setName("alerts")
    .setDescription("GitHub pull request alerts in #alerts (owner only)")
    .addSubcommand((sub) =>
      sub
        .setName("connect")
        .setDescription("Post a repository's pull request activity to #alerts")
        .addStringOption((option) => option.setName("repo").setDescription("owner/name").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("disconnect")
        .setDescription("Stop alerts for a repository")
        .addStringOption((option) =>
          option.setName("repo").setDescription("owner/name").setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List connected repositories")),
].map((command) => command.toJSON());

export interface CommandContext {
  store: Store;
  tasks: TaskManager;
  alerts: Alerts;
  access: Access;
  setup(): Promise<GuildSetup>;
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, context: CommandContext) {
  const typed = interaction.options.getFocused().toLowerCase();
  await interaction.respond(
    context.alerts
      .repos()
      .filter((repo) => repo.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((repo) => ({ name: repo, value: repo })),
  );
}

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const userId = interaction.user.id;
  const ownerOnly = interaction.commandName === "alerts";
  if (ownerOnly ? !context.access.isOwner(userId) : !context.access.canUse(userId, interaction.member)) {
    const { role } = await context.setup().catch(() => ({ role: undefined }));
    await reply(
      interaction,
      ownerOnly
        ? "Only the bot's owner can do that."
        : `You need the ${role ? `<@&${role.id}>` : "AgentDock User"} role to use these agents.`,
    );
    return;
  }
  try {
    switch (interaction.commandName) {
      case "task": {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { tasks } = await context.setup();
        const thread = await context.tasks.create(tasks, userId, interaction.options.getString("title"));
        return await interaction.editReply(`Opened ${thread}. Pick a project there, then mention me.`);
      }
      case "stop":
        return await stopCommand(interaction, context);
      case "status":
        return await statusCommand(interaction, context);
      case "alerts":
        return await alertsCommand(interaction, context);
    }
  } catch (error) {
    const known = error instanceof TaskError || error instanceof AlertError;
    if (!known) console.error(`/${interaction.commandName} failed`, error);
    await reply(interaction, known ? error.message : "Something went wrong; the details are in the bot's log.");
  }
}

async function stopCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const task = context.store.task(interaction.channelId);
  if (!task) return reply(interaction, "Run this inside a task's thread.");
  if (interaction.user.id !== task.ownerId && !context.access.isOwner(interaction.user.id))
    return reply(interaction, "Only whoever opened this task, or the bot's owner, can stop it.");
  if (!context.tasks.stop(task.threadId)) return reply(interaction, "Nothing is running here.");
  await interaction.reply({ content: `Stopping… (<@${interaction.user.id}>)`, allowedMentions: { parse: [] } });
}

async function statusCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const task = context.store.task(interaction.channelId);
  if (task) {
    // A task still marked working with no live turn was cut off by a restart.
    const status = task.status === "working" && !context.tasks.isRunning(task.threadId) ? "stopped" : task.status;
    const where = task.project ? ` in \`${task.project}\`` : "";
    return reply(interaction, `**${PROVIDER_NAMES[task.provider]}**${where} · ${status} · opened by <@${task.ownerId}>`);
  }
  const running = context.tasks.running();
  return reply(interaction, running.length ? running.map((id) => `- <#${id}>`).join("\n") : "No tasks are running.");
}

async function alertsCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  if (sub === "list") {
    const repos = context.alerts.repos();
    return reply(interaction, repos.length ? repos.map((repo) => `- \`${repo}\``).join("\n") : "No repositories connected.");
  }
  const repo = interaction.options.getString("repo", true).trim();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (sub === "connect") {
    const { alerts } = await context.setup();
    const outcome = await context.alerts.connect(repo, alerts);
    return interaction.editReply(
      outcome === "already" ? `\`${repo}\` is already connected.` : `Pull request activity from \`${repo}\` will appear in ${alerts}.`,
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
