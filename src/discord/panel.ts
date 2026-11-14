import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type Interaction,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { Usage } from "../agents/types.js";
import type { Agent, PermissionLevel } from "../store.js";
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
 * `/agents`: for the owner, one private panel to choose who may use the bot and how each agent
 * behaves; for everyone else, what the bot offers and whether they may use it.
 */
export class AgentsPanel {
  constructor(private readonly context: CommandContext) {}

  async open(interaction: ChatInputCommandInteraction) {
    const owner = this.context.access.isOwner(interaction.user.id);
    const view = owner ? this.home() : { content: this.summary(interaction), components: [] };
    await interaction.reply({ ...view, flags: MessageFlags.Ephemeral, allowedMentions: NONE });
  }

  /** Handles the panel's menus and buttons; false when the interaction isn't one of them. */
  async handle(interaction: Interaction): Promise<boolean> {
    if (!interaction.isMessageComponent() || !interaction.customId.startsWith("panel:")) return false;
    const { store, access, router } = this.context;
    if (!access.isOwner(interaction.user.id)) {
      await interaction.reply({ content: "Only the bot's owner can change its settings.", flags: MessageFlags.Ephemeral });
      return true;
    }
    const [, action, agentId] = interaction.customId.split(":");

    if (action === "roles" && interaction.isRoleSelectMenu()) access.set("allowedRoles", interaction.values);
    else if (action === "people" && interaction.isUserSelectMenu())
      // Bots are picked in their own menu, where it's clear what allowing one means.
      access.set("allowedUsers", interaction.values.filter((id) => !interaction.users.get(id)?.bot));
    else if (action === "bots" && interaction.isUserSelectMenu())
      access.set("allowedBots", interaction.values.filter((id) => interaction.users.get(id)?.bot && id !== interaction.client.user.id));
    else if (action === "home" && interaction.isButton()) {
      // Falls through to redraw the first view.
    } else if (action === "usage" && interaction.isButton()) {
      // Reading usage starts each agent's CLI, which takes a few seconds.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reports = await Promise.all(
        store.agents().map(async (agent) => {
          try {
            return formatUsage(agent.name, await router.usage(agent));
          } catch (error) {
            return `**${agent.name}** · couldn't read usage: ${error instanceof Error ? error.message : String(error)}`;
          }
        }),
      );
      await interaction.editReply({ content: reports.join("\n\n").slice(0, 1900) || "No agents are set up.", allowedMentions: NONE });
      return true;
    } else {
      const id = action === "open" && interaction.isStringSelectMenu() ? interaction.values[0] : agentId;
      const agent = id ? store.agent(id) : undefined;
      if (!agent) {
        await interaction.reply({ content: "That agent isn't set up on this bot any more.", flags: MessageFlags.Ephemeral });
        return true;
      }
      let note: string | undefined;
      if (action === "model" && interaction.isStringSelectMenu()) {
        const model = interaction.values[0] === "default" ? null : (interaction.values[0] ?? null);
        store.saveAgent({ ...agent, model });
        note = model ? `Uses \`${model}\` from its next turn.` : "Uses its default model from its next turn.";
      } else if (action === "permission" && interaction.isStringSelectMenu()) {
        const permission = interaction.values[0] as PermissionLevel;
        store.saveAgent({ ...agent, permission });
        note = `Permissions: ${LEVELS[permission].label.toLowerCase()}.`;
      } else if (action === "default" && interaction.isButton()) {
        store.setSetting("defaultAgent", agent.id);
        note = "Answers by default from now on.";
      } else if (action !== "open") return false;
      // Listing models may mean starting the agent's CLI; answer Discord first.
      await interaction.deferUpdate();
      await interaction.editReply({ ...(await this.agentView(store.agent(agent.id)!, note)), allowedMentions: NONE });
      return true;
    }
    await interaction.update({ ...this.home(), allowedMentions: NONE });
    return true;
  }

  /** What someone who isn't the owner sees. */
  private summary(interaction: ChatInputCommandInteraction): string {
    const { store, access } = this.context;
    const allowed = access.canUse(interaction.user.id, interaction.member);
    return [
      `These are <@${this.context.ownerId()}>'s agents: ${store.agents().map((agent) => agent.name).join(", ") || "none set up"}.`,
      allowed
        ? `You can use them: mention ${this.context.me()} with what you'd like done. /help shows what else you can say.`
        : "You're not on the list to use them yet. Their owner can add you, or one of your roles, here.",
    ].join("\n");
  }

  private home(): View {
    const { store, access, router } = this.context;
    const agents = store.agents();
    const chosen = defaultAgent(store.setting("defaultAgent"), agents);
    const line = (agent: Agent) => {
      const busy = router.busyIn(agent).length;
      const state = busy ? `🟡 working in ${busy} thread${busy === 1 ? "" : "s"}` : "🟢 ready";
      return `**${agent.name}**${agent.id === chosen?.id ? " (default)" : ""} · ${state}${agent.model ? ` · \`${agent.model}\`` : ""} · ${LEVELS[agent.permission].label.toLowerCase()}`;
    };
    const list = (ids: string[], mention: (id: string) => string, none: string) => (ids.length ? ids.map(mention).join(", ") : none);
    const content = [
      "**Your agents**",
      agents.length ? agents.map(line).join("\n") : "None found on this machine. Run `agentdock setup` again after installing one.",
      "",
      "**Who can use them** (besides you)",
      `Roles: ${list(access.roles, (id) => `<@&${id}>`, "none")}`,
      `People: ${list(access.users, (id) => `<@${id}>`, "none")}`,
      `Bots that can hand them work: ${list(access.bots, (id) => `<@${id}>`, "none")}`,
      "-# Anyone you add can have your agents work on this machine. Approvals for their requests still come to you.",
    ].join("\n");
    const rows: Row[] = [];
    if (agents.length)
      rows.push(
        row(
          new StringSelectMenuBuilder()
            .setCustomId("panel:open")
            .setPlaceholder("Change an agent's model or permissions…")
            .addOptions(agents.map((agent) => ({ label: agent.name, value: agent.id }))),
        ),
      );
    rows.push(
      row(new RoleSelectMenuBuilder().setCustomId("panel:roles").setPlaceholder("Roles that can use your agents").setMinValues(0).setMaxValues(25).setDefaultRoles(access.roles.slice(0, 25))),
      row(new UserSelectMenuBuilder().setCustomId("panel:people").setPlaceholder("People who can use your agents").setMinValues(0).setMaxValues(25).setDefaultUsers(access.users.slice(0, 25))),
      row(new UserSelectMenuBuilder().setCustomId("panel:bots").setPlaceholder("Other people's agent bots that can hand yours work").setMinValues(0).setMaxValues(25).setDefaultUsers(access.bots.slice(0, 25))),
    );
    if (agents.length) rows.push(row(new ButtonBuilder().setCustomId("panel:usage").setLabel("Usage").setStyle(ButtonStyle.Secondary)));
    return { content: content.slice(0, 1900), components: rows };
  }

  private async agentView(agent: Agent, note?: string): Promise<View> {
    const { router, store } = this.context;
    const models = await Promise.race([router.models(agent).catch(() => []), new Promise<[]>((resolve) => setTimeout(() => resolve([]), 2_000))]);
    const options = [
      { label: "Default", value: "default", description: "Whatever its CLI picks" },
      ...models.slice(0, 23).map((model) => ({ label: model.label.slice(0, 100), value: model.value, description: model.value.slice(0, 100) })),
    ];
    if (agent.model && !options.some((option) => option.value === agent.model)) options.push({ label: agent.model, value: agent.model, description: "Current" });
    const isDefault = defaultAgent(store.setting("defaultAgent"), store.agents())?.id === agent.id;
    return {
      content: [router.agentStatus(agent), ...(note ? ["", `-# ${note}`] : [])].join("\n").slice(0, 1900),
      components: [
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:model:${agent.id}`)
            .setPlaceholder("Model")
            .addOptions(options.map((option) => ({ ...option, default: option.value === (agent.model ?? "default") }))),
        ),
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:permission:${agent.id}`)
            .addOptions(Object.entries(LEVELS).map(([value, level]) => ({ ...level, value, default: value === agent.permission }))),
        ),
        row(
          new ButtonBuilder().setCustomId("panel:home").setLabel("Back").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`panel:default:${agent.id}`).setLabel(isDefault ? "Answers by default" : "Make default").setStyle(ButtonStyle.Secondary).setDisabled(isDefault),
        ),
      ],
    };
  }
}

/** The agent that answers when a thread hasn't picked one: the owner's choice, else the first. */
export function defaultAgent(setting: string | undefined, agents: Agent[]): Agent | undefined {
  return agents.find((agent) => agent.id === setting) ?? agents[0];
}

function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}
