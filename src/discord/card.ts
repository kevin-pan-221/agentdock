import { EmbedBuilder, type Message } from "discord.js";
import { NO_DIRECTORY } from "../directories.js";

export interface CardChannel {
  send(options: { embeds: EmbedBuilder[]; allowedMentions: { parse: [] } }): Promise<Message>;
}

const COLORS = { working: 0x5865f2, waiting: 0xf0b232, done: 0x23a55a, stopped: 0x80848e, failed: 0xda373c };
/** Discord rate-limits edits; the step line only needs to be roughly current. */
const EDIT_EVERY_MS = 3_000;

/**
 * The card that opens each turn: which agent, which model, where, and (in plain words) what it's
 * doing now. It ends as Done, Stopped or Couldn't finish, so the reply itself needs no footer.
 */
export class WorkingCard {
  private message: Message | undefined;
  private readonly embed: EmbedBuilder;
  private steps = 0;
  private step = "";
  private lastEdit = 0;
  private pending: NodeJS.Timeout | undefined;
  private ended = false;

  constructor(
    private readonly channel: CardChannel,
    private readonly details: { agent: string; model: string; project: string; note?: string },
  ) {
    this.embed = new EmbedBuilder().setColor(COLORS.working).setTitle("Working").setFooter({ text: "Mention me to send follow-ups while I work." });
    this.describe();
  }

  /** The model the CLI reports, which may be more specific than what was asked for. */
  model(name: string) {
    if (name === this.details.model) return;
    this.details.model = name;
    this.describe();
    this.schedule(true);
  }

  private describe() {
    const { agent, model, project, note } = this.details;
    this.embed.setDescription([`**${agent}** · ${model}`, project === NO_DIRECTORY ? "not in a directory" : `in \`${project}\``, ...(note ? [`-# ${note}`] : [])].join("\n"));
  }

  async start() {
    this.message = await this.channel.send({ embeds: [this.embed], allowedMentions: { parse: [] } }).catch(() => undefined);
    this.lastEdit = Date.now();
  }

  /** A step, already in plain words ("running tests"); never a command or a path. */
  stepped(description: string) {
    this.steps++;
    this.step = description;
    this.schedule();
  }

  waiting(isWaiting: boolean) {
    this.embed.setColor(isWaiting ? COLORS.waiting : COLORS.working).setTitle(isWaiting ? "Waiting for an answer" : "Working");
    this.schedule(true);
  }

  async end(outcome: "done" | "stopped" | "failed", took: string) {
    this.ended = true;
    if (this.pending) clearTimeout(this.pending);
    const title = { done: "Done", stopped: "Stopped", failed: "Couldn't finish" }[outcome];
    const steps = this.steps ? ` · ${this.steps} step${this.steps === 1 ? "" : "s"}` : "";
    this.embed.setColor(COLORS[outcome]).setTitle(title).setFooter({ text: `${took}${steps}${outcome === "done" ? " · mention me to continue" : ""}` });
    await this.message?.edit({ embeds: [this.embed] }).catch(() => {});
  }

  private schedule(now = false) {
    if (this.ended || this.pending) return;
    const wait = now ? 0 : Math.max(0, this.lastEdit + EDIT_EVERY_MS - Date.now());
    this.pending = setTimeout(() => {
      this.pending = undefined;
      if (this.ended) return;
      this.lastEdit = Date.now();
      if (this.step) this.embed.setFooter({ text: `${this.step[0]!.toUpperCase()}${this.step.slice(1)} · ${this.steps} step${this.steps === 1 ? "" : "s"}` });
      void this.message?.edit({ embeds: [this.embed] }).catch(() => {});
    }, wait);
    this.pending.unref?.();
  }
}
