import { randomUUID } from "node:crypto";
import { EmbedBuilder, MessageFlags, type Interaction, type Message } from "discord.js";
import type { Answers, ApprovalDecision, ApprovalRequest, Question } from "../agents/types.js";
import { maskSecrets } from "../secrets.js";

/** Where prompts are posted: a task thread. */
export interface PromptChannel {
  id: string;
  send(options: { content: string; embeds: EmbedBuilder[]; allowedMentions: { parse: []; users?: string[] } }): Promise<Message>;
}

/** Who a prompt is for, and which agent is asking. */
export interface PromptAudience {
  agentName: string;
  /** Approvals: the agent's owner, since it's their machine. Questions: also whoever pinged it. */
  userIds: string[];
}

interface Pending {
  threadId: string;
  audience: PromptAudience;
  message: Message;
  embed: EmbedBuilder;
  /** Turns a reply into an answer, or says what to reply instead. */
  read(text: string): { value: string[]; shown: string } | { retry: string };
  resolve(value: string[]): void;
}

const COLORS = { waiting: 0xf0b232, done: 0x23a55a, cancelled: 0x80848e };
const CODE_FENCE = /```/g;

function fenced(text: string, max = 1000): string {
  const masked = maskSecrets(text);
  const clipped = masked.length > max ? `${masked.slice(0, max)}\n…` : masked;
  return `\`\`\`\n${clipped.replace(CODE_FENCE, "ʼʼʼ")}\n\`\`\``;
}

/** Reads a chat reply to an approval: yes, no, or always. */
export function readApproval(text: string): ApprovalDecision | undefined {
  const reply = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (/^(always|yes,? always|allow always|always allow|yes for (this|the) task|for (this|the) task)\b/.test(reply)) return "allow_for_task";
  if (/^(y|yes|yeah|yep|yup|ok|okay|sure|approve[d]?|allow|go|go ahead|do it|lgtm)\b/.test(reply) || /^(👍|✅)/u.test(reply)) return "allow";
  if (/^(n|no|nope|nah|deny|denied|don'?t|stop|cancel|reject)\b/.test(reply) || /^(👎|❌)/u.test(reply)) return "deny";
  return undefined;
}

/** Reads a chat reply to a question: option numbers, an option's name, or free text. */
export function readAnswer(question: Question, text: string): string[] {
  const reply = text.trim();
  const parts = reply.split(/(?:\s*,\s*|\s+and\s+|\s+)/i).filter(Boolean);
  if (parts.length && parts.every((part) => /^\d+$/.test(part))) {
    const picked = parts.map((part) => question.options[Number(part) - 1]?.label);
    if (picked.every((label) => label !== undefined) && (question.multiSelect || picked.length === 1)) return picked as string[];
  }
  const named = question.options.find((option) => option.label.toLowerCase() === reply.toLowerCase());
  return [named?.label ?? reply];
}

/**
 * Approvals and agent questions, posted as cards that people answer by replying in the thread.
 * Only the card's audience can answer it; a reply that pings an agent is never taken as an answer.
 */
export class Prompts {
  private readonly pending = new Map<string, Pending>();

  async approval(channel: PromptChannel, audience: PromptAudience, request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision> {
    const embed = new EmbedBuilder()
      .setColor(COLORS.waiting)
      .setTitle("Approval needed")
      .setDescription(
        [
          `**${audience.agentName}** wants to: **${request.title}**`,
          fenced(request.detail),
          ...(request.reason ? [`-# ${request.reason.replace(/\n/g, " ")}`] : []),
        ].join("\n"),
      )
      .setFooter({ text: "Reply yes, no, or always (stop asking for this kind of action in this task)." });
    const [decision] = await this.post(channel, audience, embed, signal, (text) => {
      const decision = readApproval(text);
      if (!decision) return { retry: "Reply **yes**, **no**, or **always**." };
      const shown = decision === "deny" ? "Denied" : decision === "allow_for_task" ? "Approved for the rest of this task" : "Approved";
      return { value: [decision], shown };
    });
    return (decision as ApprovalDecision | undefined) ?? "deny";
  }

  /** Asks each question in turn and collects the answers by question ID. */
  async questions(channel: PromptChannel, audience: PromptAudience, questions: Question[], signal: AbortSignal): Promise<Answers> {
    const answers: Answers = {};
    for (const question of questions) {
      if (signal.aborted) break;
      const options = question.options.map(
        (option, index) => `${index + 1}. **${option.label}**${option.description ? ` — ${option.description}` : ""}`,
      );
      const hint = !options.length
        ? "Reply with your answer."
        : question.multiSelect
          ? "Reply with the numbers that apply, like 1, 3, or with your own answer."
          : "Reply with a number, or with your own answer.";
      const embed = new EmbedBuilder()
        .setColor(COLORS.waiting)
        .setTitle("Your input is needed")
        .setAuthor({ name: `${audience.agentName}${question.header ? ` · ${question.header}` : ""}`.slice(0, 256) })
        .setDescription(maskSecrets([`**${question.question}**`, ...(options.length ? ["", ...options] : [])].join("\n")).slice(0, 4000))
        .setFooter({ text: hint });
      answers[question.id] = await this.post(channel, audience, embed, signal, (text) => {
        const value = readAnswer(question, text);
        return { value, shown: value.join(", ") };
      });
    }
    return answers;
  }

  /**
   * A message in a thread where a card is waiting for its author. Returns true when it answered
   * one (or was told how to), so it isn't handled as anything else.
   */
  async answer(message: Message, repliedCardOnly = false): Promise<boolean> {
    const waiting = [...this.pending.entries()].filter(
      ([, pending]) => pending.threadId === message.channelId && pending.audience.userIds.includes(message.author.id),
    );
    if (!waiting.length) return false;
    // A Discord reply picks its card; otherwise the newest card gets it. A Discord reply to some
    // other message of the bot's (`repliedCardOnly`) is a request, not an answer.
    const replyTo = message.reference?.messageId;
    const replied = waiting.find(([, candidate]) => candidate.message.id === replyTo);
    if (repliedCardOnly && !replied) return false;
    const [id, pending] = replied ?? waiting.at(-1)!;
    const read = pending.read(message.content);
    if ("retry" in read) {
      await message.reply({ content: read.retry, allowedMentions: { parse: [] } }).catch(() => {});
      return true;
    }
    this.pending.delete(id);
    pending.resolve(read.value);
    await message.react("✅").catch(() => {});
    const who = message.member?.displayName ?? message.author.username;
    pending.embed.setColor(COLORS.done).setFooter({ text: `${read.shown.slice(0, 200)} — ${who}` });
    await pending.message.edit({ embeds: [pending.embed] }).catch(() => {});
    return true;
  }

  /** Buttons left on cards from before prompts moved to chat replies. */
  async handle(interaction: Interaction): Promise<boolean> {
    if (!interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return false;
    const [kind] = interaction.customId.split(":");
    if (!["approval", "answer", "other", "choose", "otherText"].includes(kind ?? "")) return false;
    await interaction.reply({ content: "This prompt has expired.", flags: MessageFlags.Ephemeral }).catch(() => {});
    return true;
  }

  private post(channel: PromptChannel, audience: PromptAudience, embed: EmbedBuilder, signal: AbortSignal, read: Pending["read"]): Promise<string[]> {
    const id = randomUUID();
    return new Promise((resolve) => {
      let sent: Message | undefined;
      const onAbort = () => {
        this.pending.delete(id);
        embed.setColor(COLORS.cancelled).setFooter({ text: "Cancelled: the task stopped." });
        void sent?.edit({ embeds: [embed] }).catch(() => {});
        resolve([]);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      channel
        .send({
          content: audience.userIds.map((userId) => `<@${userId}>`).join(" "),
          embeds: [embed],
          allowedMentions: { parse: [], users: audience.userIds },
        })
        .then((message) => {
          sent = message;
          if (signal.aborted) return onAbort();
          this.pending.set(id, {
            threadId: channel.id,
            audience,
            message,
            embed,
            read,
            resolve: (value) => {
              signal.removeEventListener("abort", onAbort);
              resolve(value);
            },
          });
        })
        .catch(() => {
          signal.removeEventListener("abort", onAbort);
          resolve([]);
        });
    });
  }
}
