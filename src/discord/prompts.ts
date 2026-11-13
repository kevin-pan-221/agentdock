import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type Message,
  type MessageActionRowComponentBuilder,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { Answers, ApprovalDecision, ApprovalRequest, Question } from "../agents/types.js";

export interface PromptChannel {
  send(options: {
    content: string;
    components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
    allowedMentions: { parse: []; users?: string[] };
  }): Promise<Message>;
}

/** Who a prompt is for, and which agent is asking. */
export interface PromptAudience {
  agentName: string;
  /** Approvals: the agent's owner, since it's their machine. Questions: also whoever pinged it. */
  userIds: string[];
}

interface Pending {
  kind: "approval" | "question";
  audience: PromptAudience;
  message: Message;
  question?: Question;
  resolve(value: string[]): void;
}

const NO_MENTIONS = { parse: [] } as { parse: [] };
const CODE_FENCE = /```/g;

function fenced(text: string, max = 1400): string {
  const clipped = text.length > max ? `${text.slice(0, max)}\n…` : text;
  return `\`\`\`\n${clipped.replace(CODE_FENCE, "ʼʼʼ")}\n\`\`\``;
}

/**
 * Approval buttons and agent questions, posted into the thread by AgentDock itself. Only the
 * people in the prompt's audience can answer it: an agent's actions are approved by the person
 * whose machine it runs on.
 */
export class Prompts {
  private readonly pending = new Map<string, Pending>();

  async approval(
    channel: PromptChannel,
    audience: PromptAudience,
    request: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<ApprovalDecision> {
    const id = randomUUID();
    const row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`approval:${id}:allow`).setLabel("Approve").setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`approval:${id}:allow_for_task`)
        .setLabel("Approve for this task")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`approval:${id}:deny`).setLabel("Deny").setStyle(ButtonStyle.Danger),
    );
    const content = [
      `${audience.userIds.map((id) => `<@${id}>`).join(" ")} **${audience.agentName}** needs approval: **${request.title}**`,
      fenced(request.detail),
      ...(request.reason ? [`-# ${request.reason.replace(/\n/g, " ")}`] : []),
    ].join("\n");
    const message = await channel.send({ content, components: [row], allowedMentions: { parse: [], users: audience.userIds } });
    const [decision] = await this.wait(id, { kind: "approval", audience, message }, signal);
    return (decision as ApprovalDecision | undefined) ?? "deny";
  }

  /** Asks each question in turn and collects the answers by question ID. */
  async questions(
    channel: PromptChannel,
    audience: PromptAudience,
    questions: Question[],
    signal: AbortSignal,
  ): Promise<Answers> {
    const answers: Answers = {};
    for (const question of questions) {
      if (signal.aborted) break;
      const id = randomUUID();
      const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
      if (question.multiSelect && question.options.length) {
        rows.push(
          new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(`choose:${id}`)
              .setPlaceholder("Choose any that apply")
              .setMinValues(1)
              .setMaxValues(question.options.length)
              .addOptions(
                question.options.slice(0, 25).map((option) => ({
                  label: option.label.slice(0, 100),
                  value: option.label.slice(0, 100),
                  ...(option.description ? { description: option.description.slice(0, 100) } : {}),
                })),
              ),
          ),
        );
      } else {
        // Up to four options per row; Discord allows five buttons in a row.
        for (let start = 0; start < Math.min(question.options.length, 16); start += 4) {
          rows.push(
            new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
              question.options.slice(start, start + 4).map((option, offset) =>
                new ButtonBuilder()
                  .setCustomId(`answer:${id}:${start + offset}`)
                  .setLabel(option.label.slice(0, 80))
                  .setStyle(ButtonStyle.Primary),
              ),
            ),
          );
        }
      }
      rows.push(
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`other:${id}`)
            .setLabel(question.options.length ? "Other…" : "Answer…")
            .setStyle(ButtonStyle.Secondary),
        ),
      );
      const descriptions = question.options
        .filter((option) => option.description)
        .map((option) => `- **${option.label}**: ${option.description}`);
      const content = [
        `**${audience.agentName}** asks — **${question.header || "Question"}:** ${question.question}`,
        ...descriptions,
      ].join("\n");
      const message = await channel.send({ content, components: rows.slice(0, 5), allowedMentions: NO_MENTIONS });
      answers[question.id] = await this.wait(id, { kind: "question", audience, message, question }, signal);
    }
    return answers;
  }

  /** Handles a button, menu, or form belonging to a prompt; false when it is not one of ours. */
  async handle(interaction: Interaction): Promise<boolean> {
    if (!interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return false;
    const [kind, id, value] = interaction.customId.split(":");
    if (!id || !["approval", "answer", "other", "choose", "otherText"].includes(kind ?? "")) return false;
    const pending = this.pending.get(id);
    if (!pending) {
      await interaction.reply({ content: "This prompt is no longer waiting for an answer.", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (!pending.audience.userIds.includes(interaction.user.id)) {
      const who = pending.audience.userIds.map((userId) => `<@${userId}>`).join(" or ");
      await interaction.reply({
        content: `Only ${who} can answer this for **${pending.audience.agentName}**.`,
        allowedMentions: NO_MENTIONS,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (kind === "approval" && interaction.isButton()) {
      const label = value === "deny" ? "Denied" : value === "allow_for_task" ? "Approved for this task" : "Approved";
      await this.settle(id, [value ?? "deny"], `${label} by <@${interaction.user.id}>`, interaction);
    } else if (kind === "answer" && interaction.isButton()) {
      const option = pending.question?.options[Number(value)];
      if (option) await this.settle(id, [option.label], `Answered **${option.label}** (<@${interaction.user.id}>)`, interaction);
    } else if (kind === "choose" && interaction.isStringSelectMenu()) {
      await this.settle(id, interaction.values, `Answered **${interaction.values.join(", ")}** (<@${interaction.user.id}>)`, interaction);
    } else if (kind === "other" && interaction.isButton()) {
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId(`otherText:${id}`)
          .setTitle((pending.question?.header || "Your answer").slice(0, 45))
          .addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder()
                .setCustomId("text")
                .setLabel("Answer")
                .setStyle(TextInputStyle.Paragraph)
                .setMaxLength(2000)
                .setRequired(true),
            ),
          ),
      );
    } else if (kind === "otherText" && interaction.isModalSubmit()) {
      const text = interaction.fields.getTextInputValue("text");
      await this.settle(id, [text], `Answered by <@${interaction.user.id}>: ${text.slice(0, 200)}`, interaction);
    }
    return true;
  }

  private wait(id: string, entry: Omit<Pending, "resolve">, signal: AbortSignal): Promise<string[]> {
    return new Promise((resolve) => {
      const cancel = () => {
        if (!this.pending.delete(id)) return;
        void entry.message.edit({ content: `${entry.message.content}\n-# Cancelled: the task stopped.`, components: [] }).catch(() => {});
        resolve([]);
      };
      this.pending.set(id, {
        ...entry,
        resolve: (value) => {
          signal.removeEventListener("abort", cancel);
          resolve(value);
        },
      });
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
  }

  private async settle(
    id: string,
    value: string[],
    outcome: string,
    interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
  ) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.resolve(value);
    const content = `${pending.message.content}\n-# ${outcome}`;
    if (interaction.isModalSubmit()) {
      await interaction.deferUpdate().catch(() => {});
      await pending.message.edit({ content, components: [], allowedMentions: NO_MENTIONS }).catch(() => {});
    } else {
      await interaction.update({ content, components: [], allowedMentions: NO_MENTIONS });
    }
  }
}
