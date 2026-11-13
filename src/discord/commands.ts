import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Access } from "../access.js";
import { AlertError, type Alerts } from "../alerts.js";
import { PROVIDER_NAMES, type Provider } from "../agents/types.js";
import type { Store } from "../store.js";
import { TaskError, type TaskManager } from "../tasks.js";
import type { GuildSetup } from "./setup.js";

const agentChoices = Object.entries(PROVIDER_NAMES).map(([value, name]) => ({ name, value }));

export const COMMANDS = [
  new SlashCommandBuilder()
    .setName("task")
    .setDescription("Run a coding agent on this machine")
    .addSubcommand((sub) =>
      sub
        .setName("start")
        .setDescription("Start a task in #tasks")
        .addStringOption((option) => option.setName("prompt").setDescription("What should the agent do?").setRequired(true))
        .addStringOption((option) =>
          option.setName("workspace").setDescription("Which folder to work in").setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName("agent")
            .setDescription("Which agent")
            .addChoices(...agentChoices),
        ),
    )
    .addSubcommand((sub) => sub.setName("stop").setDescription("Stop the agent working in this task"))
    .addSubcommand((sub) => sub.setName("status").setDescription("Show this task, or every task that's running")),
  new SlashCommandBuilder()
    .setName("workspace")
    .setDescription("Folders the agents may work in (owner only)")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add or update a workspace")
        .addStringOption((option) => option.setName("name").setDescription("Short name, e.g. api").setRequired(true))
        .addStringOption((option) =>
          option.setName("path").setDescription("Folder on this machine, e.g. ~/code/api").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a workspace")
        .addStringOption((option) =>
          option.setName("name").setDescription("Workspace").setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List workspaces")),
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
  new SlashCommandBuilder().setName("setup").setDescription("Re-create #tasks, #alerts and the AgentDock User role if missing"),
].map((command) => command.toJSON());

export interface CommandContext {
  store: Store;
  tasks: TaskManager;
  alerts: Alerts;
  access: Access;
  defaultAgent: Provider;
  /** Finds or creates the channels and role; `force` re-checks them. */
  setup(force?: boolean): Promise<GuildSetup>;
}

const OWNER_ONLY = new Set(["workspace", "alerts", "setup"]);

export function expandPath(input: string): string {
  const trimmed = input.trim();
  return resolve(trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? `${homedir()}${trimmed.slice(1)}` : trimmed);
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, context: CommandContext) {
  const focused = interaction.options.getFocused(true);
  const typed = focused.value.toLowerCase();
  const names =
    interaction.commandName === "alerts"
      ? context.alerts.repos()
      : context.store.workspaces().map((workspace) => workspace.alias);
  await interaction.respond(
    names
      .filter((name) => name.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((name) => ({ name, value: name })),
  );
}

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const userId = interaction.user.id;
  const ownerOnly = OWNER_ONLY.has(interaction.commandName);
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
      case "task":
        return await taskCommand(interaction, context);
      case "workspace":
        return await workspaceCommand(interaction, context);
      case "alerts":
        return await alertsCommand(interaction, context);
      case "setup": {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const setup = await context.setup(true);
        return await interaction.editReply(`Ready: ${setup.tasks}, ${setup.alerts} and the **${setup.role.name}** role.`);
      }
    }
  } catch (error) {
    const known = error instanceof TaskError || error instanceof AlertError;
    if (!known) console.error(`/${interaction.commandName} failed`, error);
    await reply(interaction, known ? error.message : "Something went wrong; the details are in the bot's log.");
  }
}

async function taskCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  if (sub === "start") {
    const workspaces = context.store.workspaces();
    const workspace = interaction.options.getString("workspace") ?? (workspaces.length === 1 ? workspaces[0]?.alias : undefined);
    if (!workspace) {
      await reply(
        interaction,
        workspaces.length ? "Pick a workspace." : "Add a workspace first: `/workspace add name:api path:~/code/api`.",
      );
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { tasks } = await context.setup();
    const thread = await context.tasks.start({
      channel: tasks,
      userId: interaction.user.id,
      provider: (interaction.options.getString("agent") as Provider | null) ?? context.defaultAgent,
      workspace,
      prompt: interaction.options.getString("prompt", true),
    });
    await interaction.editReply(`Started ${thread}.`);
    return;
  }
  const task = context.store.task(interaction.channelId);
  if (sub === "stop") {
    if (!task) return reply(interaction, "Run this inside a task's thread.");
    if (interaction.user.id !== task.ownerId && !context.access.isOwner(interaction.user.id))
      return reply(interaction, "Only whoever started this task, or the owner, can stop it.");
    const stopped = context.tasks.stop(task.threadId);
    await interaction.reply(stopped ? `Stopping… (<@${interaction.user.id}>)` : "Nothing is running here.");
    return;
  }
  if (task) {
    const running = context.tasks.isRunning(task.threadId);
    await reply(
      interaction,
      `**${PROVIDER_NAMES[task.provider]}** in \`${task.workspace}\` · ${running ? task.status : task.status === "working" ? "stopped" : task.status} · started by <@${task.ownerId}>`,
    );
    return;
  }
  const running = context.tasks.running();
  await reply(interaction, running.length ? running.map((id) => `- <#${id}>`).join("\n") : "No tasks are running.");
}

async function workspaceCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  if (sub === "add") {
    const alias = interaction.options.getString("name", true).trim();
    if (!/^[\w.-]{1,32}$/.test(alias)) return reply(interaction, "Use letters, numbers, `-`, `_` or `.` for the name.");
    const path = expandPath(interaction.options.getString("path", true));
    let isDirectory = false;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      // Reported below.
    }
    if (!isDirectory) return reply(interaction, `\`${path}\` isn't a folder on this machine.`);
    context.store.setWorkspace({ alias, path });
    return reply(interaction, `Workspace \`${alias}\` → \`${path}\``);
  }
  if (sub === "remove") {
    const alias = interaction.options.getString("name", true);
    return reply(interaction, context.store.removeWorkspace(alias) ? `Removed \`${alias}\`.` : `No workspace called \`${alias}\`.`);
  }
  const list = context.store.workspaces().map((workspace) => `- \`${workspace.alias}\` → \`${workspace.path}\``);
  return reply(interaction, list.length ? list.join("\n") : "No workspaces yet. Add one with /workspace add.");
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
