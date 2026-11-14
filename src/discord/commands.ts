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
import type { Usage } from "../agents/types.js";
import { LOCAL_DEVICE, type Agent, type PermissionLevel, type Store } from "../store.js";
import type { GuildSetup } from "./setup.js";

export const COMMANDS = [
  new SlashCommandBuilder()
    .setName("task")
    .setDescription("Open a task thread, then ping an agent in it")
    .addStringOption((option) => option.setName("title").setDescription("Optional; otherwise named after your first request")),
  new SlashCommandBuilder().setName("stop").setDescription("Stop the agents working in this thread"),
  new SlashCommandBuilder()
    .setName("directory")
    .setDescription("Switch which directory an agent works in, in this post, or make a new one")
    .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("An agent's status, or the agents in this thread, or every thread with one working")
    .addStringOption((option) => option.setName("agent").setDescription("Which agent; leave empty for this thread").setAutocomplete(true)),
  new SlashCommandBuilder()
    .setName("agents")
    .setDescription("Connect and manage the agents on your machines")
    .addSubcommand((sub) => sub.setName("connect").setDescription("Get a command that connects your machine's Claude Code or Codex"))
    .addSubcommand((sub) => sub.setName("list").setDescription("Every connected agent and whether it's online"))
    .addSubcommand((sub) =>
      sub
        .setName("share")
        .setDescription("Let someone ping one of your agents; leave out the person to share with everyone")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true))
        .addUserOption((option) => option.setName("user").setDescription("Who; leave empty for everyone with the AgentDock User role")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("unshare")
        .setDescription("Stop someone pinging one of your agents; leave out the person to stop sharing with everyone")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true))
        .addUserOption((option) => option.setName("user").setDescription("Who; leave empty to stop sharing with everyone")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("model")
        .setDescription("Choose which model one of your agents uses")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true))
        .addStringOption((option) =>
          option.setName("model").setDescription("A model its machine offers, or default").setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("usage")
        .setDescription("How much of your subscriptions' limits your agents have used")
        .addStringOption((option) => option.setName("agent").setDescription("One agent; leave empty for all of yours").setAutocomplete(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("permissions")
        .setDescription("Choose what one of your agents may do without asking you")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true))
        .addStringOption((option) =>
          option
            .setName("level")
            .setDescription("Applies when you ping it; others' requests always ask you")
            .setRequired(true)
            .addChoices(
              { name: "Ask: approve every command and edit", value: "ask" },
              { name: "Edits: file changes go ahead, commands ask", value: "edits" },
              { name: "Full: never ask", value: "full" },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("rename")
        .setDescription("Rename one of your agents")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true))
        .addStringOption((option) =>
          option.setName("name").setDescription("New name, e.g. Kevin's reviewer").setRequired(true).setMinLength(2).setMaxLength(80),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove one of your agents")
        .addStringOption((option) => option.setName("agent").setDescription("Which agent").setRequired(true).setAutocomplete(true)),
    ),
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
  const focused = interaction.options.getFocused(true);
  if (focused.name === "model") return modelChoices(interaction, context, focused.value);
  const typed = focused.value.toLowerCase();
  const names =
    interaction.commandName === "alerts"
      ? context.alerts.repos().map(({ repo }) => repo)
      : interaction.commandName === "status"
        ? context.store.agents().map((agent) => agent.name)
        : interaction.commandName === "directory"
        ? context.store
            .agents()
            .filter((agent) => context.access.canPing(interaction.user.id, interaction.member, agent))
            .map((agent) => agent.name)
        : context.store
            .agents()
            .filter((agent) => agent.ownerId === interaction.user.id || context.access.isOwner(interaction.user.id))
            .map((agent) => agent.name);
  await interaction.respond(
    names
      .filter((name) => name.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((name) => ({ name, value: name })),
  );
}

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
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
      case "task": {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { tasks } = await context.setup();
        const thread = await context.router.open(tasks, userId, interaction.options.getString("title"));
        return await interaction.editReply(`Opened ${thread}. Ping an agent there to start.`);
      }
      case "stop": {
        const stopped = context.router.stop(interaction.channelId, userId);
        if (!stopped.length) return reply(interaction, "Nothing you can stop is running here.");
        return await interaction.reply({ content: `Stopping ${stopped.join(", ")}… (<@${userId}>)`, allowedMentions: { parse: [] } });
      }
      case "directory": {
        const name = interaction.options.getString("agent", true);
        const agent = context.store.agents().find((candidate) => candidate.name === name);
        if (!agent || !context.access.canPing(userId, interaction.member, agent)) return reply(interaction, `You can't use an agent called **${name}**.`);
        // Listing a remote machine's projects can take longer than Discord waits for a first reply.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const picker = await context.router.projectPicker(interaction.channelId, agent, userId);
        return await interaction.editReply({ ...picker, allowedMentions: { parse: [] } });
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
      case "agents":
        return await agentsCommand(interaction, context);
      case "alerts":
        return await alertsCommand(interaction, context);
    }
  } catch (error) {
    const known = error instanceof AlertError;
    if (!known) console.error(`/${interaction.commandName} failed`, error);
    await reply(interaction, known ? error.message : "Something went wrong; the details are in AgentDock's log.");
  }
}

async function agentsCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const sub = interaction.options.getSubcommand();
  const userId = interaction.user.id;
  if (sub === "connect") {
    const code = context.devices.createPairing(userId);
    const lines = [
      "Run this on the machine with your Claude Code or Codex, in the folder that holds your repos:",
      "```",
      context.connectLine(code),
      "```",
      "-# The code works once, for 10 minutes. Your agents show up here as soon as it connects; keep it running.",
    ];
    if (!context.reachable)
      lines.push("-# Other machines can't reach AgentDock yet, so for now this only works on AgentDock's own machine. The owner sets PUBLIC_URL to fix that.");
    return reply(interaction, lines.join("\n"));
  }
  if (sub === "list") {
    const agents = context.store.agents();
    if (!agents.length) return reply(interaction, "No agents yet. Connect yours with `/agents connect`.");
    const lines = agents.map((agent) => {
      const state = context.online(agent) ? "🟢 online" : "⚫ offline";
      const level = agent.permission === "ask" ? "" : ` · ${agent.permission === "full" ? "full access" : "edits allowed"}`;
      const sharing = agent.shared
        ? "shared with everyone"
        : agent.usersRoleId
          ? `shared with <@&${agent.usersRoleId}>`
          : "owner only";
      const model = agent.model ? ` · \`${agent.model}\`` : "";
      return `<@&${agent.roleId}> · <@${agent.ownerId}> · ${state} · ${sharing}${level}${model}`;
    });
    return reply(interaction, lines.join("\n"));
  }
  if (sub === "usage") return usageCommand(interaction, context);
  const name = interaction.options.getString("agent", true);
  const agent = context.store.agents().find((candidate) => candidate.name === name);
  if (!agent) return reply(interaction, `There's no agent called **${name}**.`);
  const mayManage = agent.ownerId === userId || (sub === "remove" && context.access.isOwner(userId));
  if (!mayManage) return reply(interaction, `**${agent.name}** belongs to <@${agent.ownerId}>.`);
  if (sub === "model") {
    const requested = interaction.options.getString("model", true).trim();
    const model = requested === "" || requested.toLowerCase() === "default" ? null : requested;
    context.registry.setModel(agent, model);
    return reply(
      interaction,
      model ? `**${agent.name}** uses \`${model}\` from its next turn on.` : `**${agent.name}** uses its CLI's default model from its next turn on.`,
    );
  }
  if (sub === "permissions") {
    const level = interaction.options.getString("level", true) as PermissionLevel;
    context.registry.setPermission(agent, level);
    const shared = agent.shared || agent.usersRoleId ? " People you've shared it with still need your approval." : "";
    const text: Record<PermissionLevel, string> = {
      ask: `**${agent.name}** asks you before every command and file change.`,
      edits: `**${agent.name}** changes files without asking when you ping it; commands still ask.${shared}`,
      full: `**${agent.name}** no longer asks you when you ping it: it can run any command on its machine.${shared}`,
    };
    return reply(interaction, text[level]);
  }
  if (sub === "rename") {
    const previous = agent.name;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const problem = await context.registry.rename(agent, interaction.options.getString("name", true));
    if (problem) return reply(interaction, `Couldn't rename **${previous}**: ${problem}`);
    const renamed = context.store.agent(agent.id);
    return reply(interaction, `**${previous}** is now <@&${renamed?.roleId}>. Ping it by its new name.`);
  }
  const user = interaction.options.getUser("user");
  if (user?.id === agent.ownerId) return reply(interaction, `**${agent.name}** is yours; you can always ping it.`);
  if (user?.bot) return reply(interaction, "Bots can't use agents.");
  if (sub === "share") {
    if (!user) {
      context.registry.setShared(agent, true);
      return reply(interaction, `Anyone with the AgentDock User role can now ping **${agent.name}**. Approvals still come to you.`);
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await context.registry.shareWith(agent, user.id);
    const usersRole = context.store.agent(agent.id)?.usersRoleId;
    return reply(
      interaction,
      `<@${user.id}> can now ping **${agent.name}**. Approvals still come to you.\n-# They got the ${usersRole ? `<@&${usersRole}>` : ""} role; you can also hand it out or take it away in Discord.`,
    );
  }
  if (sub === "unshare") {
    if (!user) {
      context.registry.setShared(agent, false);
      const rest = agent.usersRoleId ? ` People with <@&${agent.usersRoleId}> still can.` : "";
      return reply(interaction, `**${agent.name}** is no longer shared with everyone.${rest}`);
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const removed = await context.registry.unshareWith(agent, user.id);
    const everyone = agent.shared ? " It's still shared with everyone; leave out the person to stop that." : "";
    return reply(interaction, removed ? `<@${user.id}> can no longer ping **${agent.name}**.${everyone}` : `**${agent.name}** wasn't shared with <@${user.id}>.${everyone}`);
  }
  const { machineRemoved } = await context.registry.remove(agent);
  if (machineRemoved) context.devices.hosts.get(agent.deviceId)?.close();
  const local = agent.deviceId === LOCAL_DEVICE ? " It comes back when AgentDock restarts, unless it's removed from LOCAL_AGENTS." : "";
  return reply(interaction, `Removed **${agent.name}**.${machineRemoved ? " That machine is disconnected; connecting it again needs a new code." : ""}${local}`);
}

/** Model names for an agent, from its machine; falls back to what was typed if that takes too long. */
async function modelChoices(interaction: AutocompleteInteraction, context: CommandContext, typed: string) {
  const agent = context.store.agents().find((candidate) => candidate.name === interaction.options.getString("agent"));
  const fallback = [{ name: "Default (the CLI's own choice)", value: "default" }, ...(typed ? [{ name: typed, value: typed }] : [])];
  if (!agent || agent.ownerId !== interaction.user.id) return interaction.respond(fallback.slice(0, 1));
  // Discord gives autocomplete three seconds; listing models can start a CLI, so cap the wait.
  const models = await Promise.race([
    context.router.models(agent).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, 2_500)),
  ]);
  if (!models)
    return interaction.respond([
      { name: `Still loading ${agent.name}'s models; type again in a moment`.slice(0, 100), value: typed || "default" },
      ...fallback,
    ].slice(0, 25));
  const needle = typed.toLowerCase();
  const choices = models
    .filter((model) => `${model.label} ${model.value}`.toLowerCase().includes(needle))
    .map((model) => ({ name: `${model.label}${model.isDefault ? " (default)" : ""}${model.label === model.value ? "" : ` · ${model.value}`}`.slice(0, 100), value: model.value }));
  return interaction.respond([fallback[0]!, ...choices].slice(0, 25));
}

async function usageCommand(interaction: ChatInputCommandInteraction, context: CommandContext) {
  const name = interaction.options.getString("agent");
  const mine = context.store.agents().filter((agent) => agent.ownerId === interaction.user.id && (!name || agent.name === name));
  if (!mine.length) return reply(interaction, name ? `You don't have an agent called **${name}**.` : "You haven't connected any agents yet.");
  // Reading usage starts each agent's CLI, which takes a few seconds.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reports = await Promise.all(
    mine.map(async (agent) => {
      try {
        return formatUsage(agent.name, await context.router.usage(agent));
      } catch (error) {
        return `**${agent.name}** · couldn't read usage: ${error instanceof Error ? error.message : String(error)}`;
      }
    }),
  );
  return reply(interaction, reports.join("\n\n").slice(0, 1900));
}

export function formatUsage(name: string, usage: Usage | undefined): string {
  if (!usage) return `**${name}** · its CLI doesn't report usage`;
  if (!usage.windows.length) return `**${name}**${usage.plan ? ` · ${usage.plan} plan` : ""} · no limits reported`;
  const lines = usage.windows.map((window) => {
    const used = Math.max(0, Math.min(100, window.usedPercent));
    const bar = "▓".repeat(Math.round(used / 10)).padEnd(10, "░");
    const resets = window.resetsAt ? ` · resets <t:${Math.round(window.resetsAt / 1000)}:R>` : "";
    return `${window.label} \`${bar}\` ${Math.round(used)}%${resets}`;
  });
  return [`**${name}**${usage.plan ? ` · ${usage.plan} plan` : ""}`, ...lines].join("\n");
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
