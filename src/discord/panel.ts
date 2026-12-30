import { versionLabel } from "../version.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type Interaction,
  type Message,
  type MessageActionRowComponentBuilder,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import type { Audience } from "../access.js";
import { EFFORTS, HAS_EFFORT, LEVEL_NAMES, LEVELS, type Level, type ModelOption, type Usage } from "../agents/types.js";
import { cleanStrengths, STRENGTHS_MAX, usualStrengths } from "../agents/strengths.js";
import { SCREENSHOTS_SETTING, type Agent } from "../store.js";
import { agentNames, type CommandContext } from "./commands.js";

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;
interface View {
  content: string;
  components: Row[];
}

const NONE = { parse: [] } as { parse: [] };
const AUDIENCES: Record<Audience, { label: string; description: string }> = {
  me: { label: "Just me", description: "Nobody else gets an answer" },
  everyone: { label: "Everyone in the server", description: "Anyone who can see the channel" },
  picked: { label: "Roles and people I pick", description: "Choose them below" },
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
 * `/agents settings`: for the owner, one private screen for who may use the bot and what its agents may
 * do, with models on a second; for everyone else, what the bot offers and whether they may use it.
 */
export class AgentsPanel {
  constructor(private readonly context: CommandContext) {}

  async open(interaction: ChatInputCommandInteraction) {
    const owner = this.context.access.isOwner(interaction.user.id);
    const view = owner ? this.home(interaction.guildId) : { content: this.summary(interaction), components: [] };
    await interaction.reply({ ...view, flags: MessageFlags.Ephemeral, allowedMentions: NONE });
  }

  /**
   * "@me settings" in chat. A message can't be private, so this posts a button that opens the
   * panel privately for whoever clicks it.
   */
  async offer(message: Message, agent?: Agent) {
    const button = new ButtonBuilder()
      .setCustomId(agent ? `panel:launch:${agent.id}` : "panel:launch")
      .setLabel(agent ? `${agent.name} settings` : "Open settings")
      .setStyle(ButtonStyle.Secondary);
    await message.reply({ content: "-# Opens just for you.", components: [row(button)], allowedMentions: NONE }).catch(() => {});
  }

  /** Handles the panel's menus, buttons and form; false when the interaction isn't one of them. */
  async handle(interaction: Interaction): Promise<boolean> {
    if (interaction.isModalSubmit() && interaction.customId.startsWith("panel:strengths:")) return this.saveStrengths(interaction);
    if (!interaction.isMessageComponent() || !interaction.customId.startsWith("panel:")) return false;
    return this.handleComponent(interaction);
  }

  /** The form behind an agent's "Good at…" button. */
  private async saveStrengths(interaction: ModalSubmitInteraction): Promise<boolean> {
    const { store, access } = this.context;
    const agent = store.agent(interaction.customId.split(":")[2] ?? "");
    if (!agent || !access.isOwner(interaction.user.id)) {
      await interaction.reply({ content: agent ? "Only the bot's owner can change its settings." : "That agent isn't set up on this bot any more.", flags: MessageFlags.Ephemeral });
      return true;
    }
    const strengths = cleanStrengths(interaction.fields.getTextInputValue("strengths"));
    store.setAgentStrengths(agent.id, strengths);
    await interaction.deferUpdate();
    await interaction.editReply({ ...(await this.agentView(agent, strengths ? "Leads read that when they split work." : "Leads go by what its model is known for.")), allowedMentions: NONE });
    return true;
  }

  private async handleComponent(interaction: MessageComponentInteraction): Promise<boolean> {
    const { store, access, router } = this.context;
    const [, action, agentId] = interaction.customId.split(":");
    if (action === "launch" && interaction.isButton()) {
      const agent = agentId ? store.agent(agentId) : undefined;
      if (!access.isOwner(interaction.user.id)) await interaction.reply({ content: this.summary(interaction), flags: MessageFlags.Ephemeral, allowedMentions: NONE });
      else if (agent) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await interaction.editReply({ ...(await this.agentView(agent)), allowedMentions: NONE });
      } else await interaction.reply({ ...this.home(interaction.guildId), flags: MessageFlags.Ephemeral, allowedMentions: NONE });
      return true;
    }
    if (!access.isOwner(interaction.user.id)) {
      await interaction.reply({ content: "Only the bot's owner can change its settings.", flags: MessageFlags.Ephemeral });
      return true;
    }

    if (action === "audience" && interaction.isStringSelectMenu()) access.audience = interaction.values[0] as Audience;
    else if (action === "level" && interaction.isStringSelectMenu()) access.chosenLevel = interaction.values[0] as Level;
    else if (action === "roles" && interaction.isRoleSelectMenu()) access.set("allowedRoles", interaction.values);
    else if (action === "people" && interaction.isUserSelectMenu())
      access.set("allowedUsers", interaction.values.filter((id) => !interaction.users.get(id)?.bot));
    else if (action === "screenshots" && interaction.isButton())
      store.setSetting(SCREENSHOTS_SETTING, store.setting(SCREENSHOTS_SETTING) === "1" ? "0" : "1");
    else if (action === "home" && interaction.isButton()) {
      // Falls through to redraw the first screen.
    } else if (action === "models" && interaction.isButton()) {
      await interaction.update({ ...this.modelsView(), allowedMentions: NONE });
      // An old list refreshes now, so an agent opened next shows what its CLI offers today.
      for (const agent of store.agents()) void router.models(agent).catch(() => {});
      return true;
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
      if (action === "strengths" && interaction.isButton()) {
        const input = new TextInputBuilder().setCustomId("strengths").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(STRENGTHS_MAX).setPlaceholder(usualStrengths(agent.provider, router.modelName(agent)) ?? "good at 3D and UI, slow at tests").setValue(store.agentStrengths(agent.id) ?? "");
        const label = new LabelBuilder().setLabel("Good at, and not").setDescription("The agent that leads a swarm reads this. Empty goes back to the default.").setTextInputComponent(input);
        await interaction.showModal(new ModalBuilder().setCustomId(`panel:strengths:${agent.id}`).setTitle(agent.name.slice(0, 45)).addLabelComponents(label));
        return true;
      }
      let note: string | undefined;
      if (action === "model" && interaction.isStringSelectMenu()) {
        const model = interaction.values[0] === "default" ? null : (interaction.values[0] ?? null);
        store.saveAgent({ ...agent, model });
        note = `Uses ${router.modelLabel({ ...agent, model })} from its next turn.`;
      } else if (action === "effort" && interaction.isButton()) {
        const effort = nextEffort(store.agentEffort(agent.id));
        store.setAgentEffort(agent.id, effort);
        note = effort ? `Thinks with ${effort} effort from its next turn${effort === "low" ? ": fastest, for quick questions" : ""}.` : "Uses its CLI's default effort from its next turn.";
      } else if (action === "default" && interaction.isButton()) {
        store.setSetting("defaultAgent", agent.id);
        note = "Answers by default from now on.";
      } else if (action === "who" && interaction.isStringSelectMenu()) {
        const value = interaction.values[0];
        access.setOverride(agent.id, value === "bot" ? undefined : (value as Audience));
        note = value === "bot" ? "Follows the bot's setting for who can use it." : `Only this agent: ${AUDIENCES[value as Audience].label.toLowerCase()}.`;
      } else if (action === "whoroles" && interaction.isRoleSelectMenu()) access.set("allowedRoles", interaction.values, agent.id);
      else if (action === "whopeople" && interaction.isUserSelectMenu())
        access.set("allowedUsers", interaction.values.filter((id) => !interaction.users.get(id)?.bot), agent.id);
      else if (action !== "open") return false;
      // Listing models may mean starting the agent's CLI; answer Discord first.
      await interaction.deferUpdate();
      await interaction.editReply({ ...(await this.agentView(store.agent(agent.id)!, note)), allowedMentions: NONE });
      return true;
    }
    await interaction.update({ ...this.home(interaction.guildId), allowedMentions: NONE });
    return true;
  }

  /** What someone who isn't the owner sees. */
  private summary(interaction: ChatInputCommandInteraction | MessageComponentInteraction): string {
    const { store, access } = this.context;
    const agents = store.agents();
    const usable = access.usable(interaction.user.id, interaction.member, agents.map((agent) => agent.id));
    const names = agentNames(this.context, interaction.guildId);
    const which = usable.length === agents.length ? "them" : usable.map((id) => store.agent(id)!.name).join(" and ");
    return [
      `These are <@${this.context.ownerId()}>'s agents: ${agents.map((agent) => `${agent.name}${store.agentOff(agent.id) ? " (off)" : ""}`).join(", ") || "none set up"}.`,
      usable.length
        ? `You can use ${which} (${LEVEL_NAMES[access.level].label.toLowerCase()}): mention ${this.context.me()}${names.length ? `, or one of them by name (${names.join(", ")}),` : ""} with what you'd like done. /help shows what else you can say.`
        : "You're not on the list to use them. Their owner can add you, or one of your roles, here.",
    ].join("\n");
  }

  private home(guildId: string | null): View {
    const { store, access, router } = this.context;
    const names = agentNames(this.context, guildId);
    const channelNotes = guildId ? this.context.channelNotes(guildId) : [];
    const agents = store.agents();
    const chosen = defaultAgent(store.setting("defaultAgent"), agents);
    const busy = agents.reduce((count, agent) => count + router.busyIn(agent).length, 0);
    const level = access.level;
    const capped = access.chosenLevel !== level;
    const screenshots = store.setting(SCREENSHOTS_SETTING) === "1";
    const content = [
      `${this.context.me()} · ${agents.map((agent) => `${agent.name}${store.agentOff(agent.id) ? " (off)" : agent.id === chosen?.id ? " (default)" : ""}`).join(", ") || "no agents found on this machine"} · ${busy ? `🟡 working in ${busy} thread${busy === 1 ? "" : "s"}` : "🟢 ready"}`,
      names.length
        ? `-# People can also mention each agent by name: ${names.join(", ")}`
        : `-# Give me the Manage Roles permission and restart me to add an @name for each agent, like @…-codex.`,
      "",
      `**Who can use it:** ${AUDIENCES[access.audience].label}`,
      ...agents.flatMap((agent) => {
        const own = access.override(agent.id);
        return own ? [`-# ${agent.name} has its own: ${AUDIENCES[own].label.toLowerCase()}`] : [];
      }),
      `**What agents may do:** ${LEVEL_NAMES[level].label}${capped ? ` (capped on your machine; ${LEVEL_NAMES[access.chosenLevel].label} is set here)` : ""}`,
      "-# The same for everyone who can use it, you included. When something needs approval, you or whoever asked can answer.",
      `**Browser screenshots:** ${screenshots ? "shown on agents' cards" : "off"}`,
      "-# Screenshots aren't masked like text, so whatever the agent's browser shows, logged-in pages included, shows in the thread.",
      `-# ${versionLabel()}: restarting me updates me.`,
      ...channelNotes.map((note) => `-# ⚠️ ${note}`),
    ].join("\n");
    const rows: Row[] = [
      row(
        new StringSelectMenuBuilder()
          .setCustomId("panel:audience")
          .addOptions(Object.entries(AUDIENCES).map(([value, option]) => ({ ...option, value, default: value === access.audience }))),
      ),
    ];
    if (access.audience === "picked")
      rows.push(
        row(new RoleSelectMenuBuilder().setCustomId("panel:roles").setPlaceholder("Roles that can use it").setMinValues(0).setMaxValues(25).setDefaultRoles(access.roles().slice(0, 25))),
        row(new UserSelectMenuBuilder().setCustomId("panel:people").setPlaceholder("People who can use it").setMinValues(0).setMaxValues(25).setDefaultUsers(access.users().slice(0, 25))),
      );
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId("panel:level")
          .addOptions(LEVELS.map((value) => ({ ...LEVEL_NAMES[value], value, default: value === access.chosenLevel }))),
      ),
      row(
        new ButtonBuilder().setCustomId("panel:models").setLabel("Each agent…").setStyle(ButtonStyle.Secondary).setDisabled(!agents.length),
        new ButtonBuilder().setCustomId("panel:usage").setLabel("Usage").setStyle(ButtonStyle.Secondary).setDisabled(!agents.length),
        new ButtonBuilder()
          .setCustomId("panel:screenshots")
          .setLabel(screenshots ? "Hide screenshots" : "Show screenshots")
          .setStyle(ButtonStyle.Secondary),
      ),
    );
    return { content: content.slice(0, 1900), components: rows };
  }

  private modelsView(): View {
    const { store, access, router } = this.context;
    const agents = store.agents();
    const chosen = defaultAgent(store.setting("defaultAgent"), agents);
    return {
      content: [
        "**Each agent:** its model, who can use it, and which answers by default",
        ...agents.map((agent) => {
          const own = access.override(agent.id);
          return `**${agent.name}**${store.agentOff(agent.id) ? " (off)" : agent.id === chosen?.id ? " (default)" : ""} · ${router.modelLabel(agent)} · ${own ? AUDIENCES[own].label.toLowerCase() : "who: same as the bot"}`;
        }),
      ].join("\n"),
      components: [
        row(
          new StringSelectMenuBuilder()
            .setCustomId("panel:open")
            .setPlaceholder("Change an agent…")
            .addOptions(agents.map((agent) => ({ label: agent.name, value: agent.id }))),
        ),
        row(new ButtonBuilder().setCustomId("panel:home").setLabel("Back").setStyle(ButtonStyle.Secondary)),
      ],
    };
  }

  private async agentView(agent: Agent, note?: string): Promise<View> {
    const { router, store, access } = this.context;
    const own = access.override(agent.id);
    // The reply is deferred, so a slow CLI can take a while; past that, the list fills in behind.
    const listed = await Promise.race([
      router.models(agent).then(
        (models) => ({ models }),
        (error: unknown) => ({ models: [], problem: `Couldn't list ${agent.name}'s models: ${error instanceof Error ? error.message : String(error)}` }),
      ),
      new Promise<{ models: []; problem: string }>((resolve) =>
        setTimeout(() => resolve({ models: [], problem: `${agent.name} is still listing its models; press Back and open it again in a moment.` }), 10_000),
      ),
    ]);
    if (!note && "problem" in listed) note = listed.problem;
    const options = modelOptions(listed.models);
    if (agent.model && !options.some((option) => option.value === agent.model)) options.push({ label: agent.model, value: agent.model, description: "Current" });
    const isDefault = defaultAgent(store.setting("defaultAgent"), store.agents())?.id === agent.id;
    return {
      content: [router.agentStatus(agent), `**For leads:** ${router.strengths(agent) ?? "nothing said about what it's good at"}`, ...(note ? ["", `-# ${note}`] : [])].join("\n").slice(0, 1900),
      components: [
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:model:${agent.id}`)
            .setPlaceholder("Model")
            .addOptions(options.map((option) => ({ ...option, default: option.value === (agent.model ?? "default") }))),
        ),
        row(
          new StringSelectMenuBuilder()
            .setCustomId(`panel:who:${agent.id}`)
            .addOptions([
              { label: "Same as the bot", value: "bot", description: `Now: ${AUDIENCES[access.audience].label.toLowerCase()}`, default: !own },
              ...Object.entries(AUDIENCES).map(([value, option]) => ({ ...option, label: `Only this agent: ${option.label.toLowerCase()}`, value, default: value === own })),
            ]),
        ),
        ...(own === "picked"
          ? [
              row(new RoleSelectMenuBuilder().setCustomId(`panel:whoroles:${agent.id}`).setPlaceholder("Roles that can use this agent").setMinValues(0).setMaxValues(25).setDefaultRoles(access.roles(agent.id).slice(0, 25))),
              row(new UserSelectMenuBuilder().setCustomId(`panel:whopeople:${agent.id}`).setPlaceholder("People who can use this agent").setMinValues(0).setMaxValues(25).setDefaultUsers(access.users(agent.id).slice(0, 25))),
            ]
          : []),
        row(
          new ButtonBuilder().setCustomId("panel:models").setLabel("Back").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`panel:default:${agent.id}`).setLabel(isDefault ? "Answers by default" : "Make default").setStyle(ButtonStyle.Secondary).setDisabled(isDefault),
          // A button, not a menu: with picked roles and people the view already has Discord's five rows.
          ...(HAS_EFFORT.includes(agent.provider)
            ? [new ButtonBuilder().setCustomId(`panel:effort:${agent.id}`).setLabel(`Effort: ${store.agentEffort(agent.id) ?? "default"}`).setStyle(ButtonStyle.Secondary)]
            : []),
          new ButtonBuilder().setCustomId(`panel:strengths:${agent.id}`).setLabel("Good at…").setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }
}

/** Each press moves to the next level, then back to the CLI's default. */
export function nextEffort(current: (typeof EFFORTS)[number] | undefined): (typeof EFFORTS)[number] | undefined {
  return current ? EFFORTS[EFFORTS.indexOf(current) + 1] : EFFORTS[0];
}

/**
 * The model menu: the default first, by name when it's known, then the CLI's models. Discord
 * refuses a menu with two options of one value, so repeats are dropped.
 */
export function modelOptions(models: ModelOption[]): { label: string; value: string; description: string }[] {
  const seen = new Set(["default"]);
  const usual = models.find((model) => model.isDefault)?.label;
  return [
    { label: (usual ? `${usual} (its default)` : "Default").slice(0, 100), value: "default", description: "Follows the agent's own settings on this machine" },
    ...models
      .filter((model) => model.value && !seen.has(model.value) && seen.add(model.value))
      .slice(0, 23)
      .map((model) => ({ label: model.label.slice(0, 100) || model.value.slice(0, 100), value: model.value.slice(0, 100), description: model.value.slice(0, 100) })),
  ];
}

/** The agent that answers when a thread hasn't picked one: the owner's choice, else the first. */
export function defaultAgent(setting: string | undefined, agents: Agent[]): Agent | undefined {
  return agents.find((agent) => agent.id === setting) ?? agents[0];
}

function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}
