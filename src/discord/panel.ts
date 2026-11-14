import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type Interaction,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import { PROVIDER_NAMES, type Usage } from "../agents/types.js";
import { LOCAL_DEVICE, type Agent, type PermissionLevel } from "../store.js";
import type { CommandContext } from "./commands.js";

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;
interface View {
  content: string;
  components: Row[];
}

const NONE = { parse: [] } as { parse: [] };
const LEVELS: Record<PermissionLevel, { label: string; description: string }> = {
  ask: { label: "Ask me first", description: "Approve every command and file change" },
  edits: { label: "Edits are fine", description: "File changes go ahead; commands ask" },
  full: { label: "Full access", description: "Never asks (only for your own requests)" },
};
const SHARING = {
  me: { label: "Only me", description: "Nobody else can ping it" },
  people: { label: "Me and people I pick", description: "Pick them below" },
  everyone: { label: "Everyone with the AgentDock role", description: "Approvals still come to you" },
};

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

/**
 * `/agents`: one private panel for everything about your agents. The first view lists them and
 * offers to connect a machine; picking one shows its settings as menus, changed in place.
 */
export class AgentsPanel {
  /** Usage takes a CLI start to read, so a fresh reading is reused while settings change. */
  private readonly usage = new Map<string, { at: number; text: string }>();

  constructor(private readonly context: CommandContext) {}

  async open(interaction: ChatInputCommandInteraction) {
    await interaction.reply({ ...this.home(interaction.user.id, interaction.member), flags: MessageFlags.Ephemeral, allowedMentions: NONE });
  }

  /** Handles the panel's menus, buttons and forms; false when the interaction isn't one of them. */
  async handle(interaction: Interaction): Promise<boolean> {
    if (!(interaction.isMessageComponent() || interaction.isModalSubmit()) || !interaction.customId.startsWith("panel:")) return false;
    const [, action, agentId] = interaction.customId.split(":");
    const userId = interaction.user.id;
    const { store, registry } = this.context;

    if (action === "home" && interaction.isButton()) {
      await interaction.update({ ...this.home(userId, interaction.member), allowedMentions: NONE });
      return true;
    }
    if (action === "connect" && interaction.isButton()) {
      await interaction.reply({ content: this.connectText(userId), flags: MessageFlags.Ephemeral, allowedMentions: NONE });
      return true;
    }
    if (action === "usage" && interaction.isButton()) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const mine = store.agents().filter((agent) => agent.ownerId === userId);
      const reports = await Promise.all(mine.map((agent) => this.usageText(agent, true)));
      await interaction.editReply({ content: reports.join("\n\n").slice(0, 1900) || "No agents yet.", allowedMentions: NONE });
      return true;
    }

    const id = action === "open" && interaction.isStringSelectMenu() ? interaction.values[0] : agentId;
    const agent = id ? store.agent(id) : undefined;
    if (!agent) {
      if (interaction.isRepliable()) await interaction.reply({ content: "That agent was removed.", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (agent.ownerId !== userId) {
      if (interaction.isRepliable()) await interaction.reply({ content: `**${agent.name}** belongs to <@${agent.ownerId}>.`, flags: MessageFlags.Ephemeral, allowedMentions: NONE });
      return true;
    }

    if (action === "rename" && interaction.isButton()) {
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId(`panel:renamed:${agent.id}`)
          .setTitle("Rename agent")
          .addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId("name").setLabel("New name").setStyle(TextInputStyle.Short).setValue(agent.name).setMinLength(2).setMaxLength(80),
            ),
          ),
      );
      return true;
    }
    if (action === "remove" && interaction.isButton()) {
      await interaction.update({ ...(await this.agentView(agent, `Remove **${agent.name}**? Its role goes away and pinging it stops working.`, true)), allowedMentions: NONE });
      return true;
    }
    if (action === "open-again" && interaction.isButton()) {
      await interaction.update({ ...(await this.agentView(agent)), allowedMentions: NONE });
      return true;
    }
    if (action === "removed" && interaction.isButton()) {
      const { machineRemoved } = await registry.remove(agent);
      if (machineRemoved) this.context.devices.hosts.get(agent.deviceId)?.close();
      const local = agent.deviceId === LOCAL_DEVICE ? " It comes back when AgentDock restarts, unless it's taken out of LOCAL_AGENTS." : "";
      const home = this.home(userId, interaction.member);
      await interaction.update({ ...home, content: `Removed **${agent.name}**.${local}\n\n${home.content}`, allowedMentions: NONE });
      return true;
    }

    // Opening an agent may mean reading usage and models from its machine; answer Discord first.
    if (action === "open" && interaction.isStringSelectMenu()) {
      await interaction.deferUpdate();
      await interaction.editReply({ ...(await this.agentView(agent)), allowedMentions: NONE });
      return true;
    }

    let note: string | undefined;
    if (action === "model" && interaction.isStringSelectMenu()) {
      const model = interaction.values[0] === "default" ? null : (interaction.values[0] ?? null);
      registry.setModel(agent, model);
      note = model ? `Uses \`${model}\` from its next turn.` : "Uses its default model from its next turn.";
    } else if (action === "permission" && interaction.isStringSelectMenu()) {
      registry.setPermission(agent, interaction.values[0] as PermissionLevel);
      note = `Permissions: ${LEVELS[interaction.values[0] as PermissionLevel].label.toLowerCase()}.`;
    } else if (action === "sharing" && interaction.isStringSelectMenu()) {
      const choice = interaction.values[0] as keyof typeof SHARING;
      registry.setShared(agent, choice === "everyone");
      if (choice === "me") for (const person of store.shares(agent.id)) await registry.unshareWith(agent, person).catch(() => {});
      note = choice === "people" ? "Pick the people below." : `Shared with: ${SHARING[choice].label.toLowerCase()}.`;
    } else if (action === "people" && interaction.isUserSelectMenu()) {
      // Changing roles is a few calls to Discord; answer first.
      await interaction.deferUpdate();
      const picked = new Set(interaction.values.filter((person) => person !== agent.ownerId && !interaction.users.get(person)?.bot));
      const before = new Set(store.shares(agent.id));
      for (const person of picked) if (!before.has(person)) await registry.shareWith(store.agent(agent.id)!, person);
      for (const person of before) if (!picked.has(person)) await registry.unshareWith(store.agent(agent.id)!, person);
      const fresh = store.agent(agent.id)!;
      await interaction.editReply({ ...(await this.agentView(fresh, picked.size ? `Shared with ${[...picked].map((person) => `<@${person}>`).join(", ")}.` : "Not shared with anyone in particular.")), allowedMentions: NONE });
      return true;
    } else if (action === "renamed" && interaction.isModalSubmit()) {
      const problem = await registry.rename(agent, interaction.fields.getTextInputValue("name"));
      note = problem ? `Couldn't rename it: ${problem}` : "Renamed. Ping it by its new name.";
    } else {
      return false;
    }
    const view = await this.agentView(store.agent(agent.id)!, note);
    if (interaction.isModalSubmit()) {
      if (interaction.isFromMessage()) await interaction.update({ ...view, allowedMentions: NONE });
    } else await interaction.update({ ...view, allowedMentions: NONE });
    return true;
  }

  private home(userId: string, member: Parameters<CommandContext["access"]["canPing"]>[1]): View {
    const { store, access, router } = this.context;
    const all = store.agents();
    const mine = all.filter((agent) => agent.ownerId === userId);
    const shared = all.filter((agent) => agent.ownerId !== userId && access.canPing(userId, member, agent));
    const line = (agent: Agent) => {
      const busy = router.busyIn(agent).length;
      const state = this.context.online(agent) ? (busy ? `🟡 working in ${busy} thread${busy === 1 ? "" : "s"}` : "🟢 online") : "⚫ offline";
      return `<@&${agent.roleId}> · ${PROVIDER_NAMES[agent.provider]} · ${state}${agent.model ? ` · \`${agent.model}\`` : ""}`;
    };
    const content = [
      "**Your agents**",
      mine.length ? mine.map(line).join("\n") : "None yet. Connect a machine to add your Claude Code, Codex or Antigravity.",
      ...(shared.length ? ["", "**Shared with you**", shared.map((agent) => `${line(agent)} · <@${agent.ownerId}>'s`).join("\n")] : []),
      "",
      "-# Ping an agent anywhere to give it work. /help shows what else you can say.",
    ].join("\n");
    const rows: Row[] = [];
    if (mine.length)
      rows.push(
        row(
          new StringSelectMenuBuilder()
            .setCustomId("panel:open")
            .setPlaceholder("Change one of your agents…")
            .addOptions(mine.slice(0, 25).map((agent) => ({ label: agent.name.slice(0, 100), value: agent.id, description: PROVIDER_NAMES[agent.provider] }))),
        ),
      );
    rows.push(
      row(
        new ButtonBuilder().setCustomId("panel:connect").setLabel("Connect a machine").setStyle(ButtonStyle.Primary),
        ...(mine.length ? [new ButtonBuilder().setCustomId("panel:usage").setLabel("Usage").setStyle(ButtonStyle.Secondary)] : []),
      ),
    );
    return { content: content.slice(0, 1900), components: rows };
  }

  private async agentView(agent: Agent, note?: string, confirmRemove = false): Promise<View> {
    const { store, router } = this.context;
    const machine = agent.deviceId === LOCAL_DEVICE ? "AgentDock's machine" : (store.device(agent.deviceId)?.label ?? "a connected machine");
    const models = await Promise.race([router.models(agent).catch(() => []), new Promise<[]>((resolve) => setTimeout(() => resolve([]), 2_000))]);
    const usage = await this.usageText(agent, false);
    const content = [router.agentStatus(agent, machine), "", usage, ...(note ? ["", `-# ${note}`] : [])].join("\n").slice(0, 1900);

    const modelOptions = [
      { label: "Default", value: "default", description: "Whatever its CLI picks" },
      ...models.slice(0, 23).map((model) => ({ label: model.label.slice(0, 100), value: model.value, description: model.value.slice(0, 100) })),
    ];
    if (agent.model && !modelOptions.some((option) => option.value === agent.model)) modelOptions.push({ label: agent.model, value: agent.model, description: "Current" });
    const sharing: keyof typeof SHARING = agent.shared ? "everyone" : store.shares(agent.id).length ? "people" : "me";
    const people = store.shares(agent.id);
    const buttons = confirmRemove
      ? [
          new ButtonBuilder().setCustomId(`panel:removed:${agent.id}`).setLabel(`Remove ${agent.name}`.slice(0, 80)).setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`panel:open-again:${agent.id}`).setLabel("Keep it").setStyle(ButtonStyle.Secondary),
        ]
      : [
          new ButtonBuilder().setCustomId("panel:home").setLabel("Back").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`panel:rename:${agent.id}`).setLabel("Rename").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`panel:remove:${agent.id}`).setLabel("Remove").setStyle(ButtonStyle.Danger),
        ];
    return {
      content,
      components: [
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:model:${agent.id}`)
            .setPlaceholder("Model")
            .addOptions(modelOptions.map((option) => ({ ...option, default: option.value === (agent.model ?? "default") }))),
        ),
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:permission:${agent.id}`)
            .addOptions(Object.entries(LEVELS).map(([value, level]) => ({ ...level, value, default: value === agent.permission }))),
        ),
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:sharing:${agent.id}`)
            .addOptions(Object.entries(SHARING).map(([value, option]) => ({ ...option, value, default: value === sharing }))),
        ),
        row(
          new UserSelectMenuBuilder()
            .setCustomId(`panel:people:${agent.id}`)
            .setPlaceholder("People who can ping it")
            .setMinValues(0)
            .setMaxValues(25)
            .setDefaultUsers(people.slice(0, 25)),
        ),
        row(...buttons),
      ],
    };
  }

  private async usageText(agent: Agent, fresh: boolean): Promise<string> {
    const cached = this.usage.get(agent.id);
    if (!fresh && cached && cached.at > Date.now() - 60_000) return cached.text;
    let text: string;
    try {
      const usage = await Promise.race([
        this.context.router.usage(agent),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("took too long")), 8_000)),
      ]);
      text = formatUsage("Usage", usage).replace(/^\*\*Usage\*\* · /, "**Usage** · ");
    } catch (error) {
      text = `**Usage** · couldn't read it: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.usage.set(agent.id, { at: Date.now(), text });
    return fresh ? text.replace(/^\*\*Usage\*\*/, `**${agent.name}**`) : text;
  }

  private connectText(userId: string): string {
    const code = this.context.devices.createPairing(userId);
    const lines = [
      "Run this on the machine with your Claude Code, Codex or Antigravity, in the folder that holds your repos:",
      "```",
      this.context.connectLine(code),
      "```",
      "-# The code works once, for 10 minutes. Your agents show up as soon as it connects; keep it running.",
    ];
    if (!this.context.reachable)
      lines.push("-# Other machines can't reach AgentDock yet, so for now this only works on AgentDock's own machine. The owner sets PUBLIC_URL to fix that.");
    return lines.join("\n");
  }
}

function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}
