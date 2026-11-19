import { EmbedBuilder, type Message } from "discord.js";
import { NO_DIRECTORY } from "../directories.js";

export interface CardChannel {
  send(options: { embeds: EmbedBuilder[]; allowedMentions: { parse: [] } }): Promise<Message>;
}

const COLORS = { working: 0x5865f2, waiting: 0xf0b232, done: 0x23a55a, stopped: 0x80848e, failed: 0xda373c };
/** Discord rate-limits edits; the step line only needs to be roughly current. */
const EDIT_EVERY_MS = 3_000;
/** A slow step (a long web search, a big build) still shows time passing, so it doesn't read as stuck. */
const TICK_MS = 30_000;
const STARTING = 'Follow-ups wait until this finishes · mention me with "stop" to interrupt';

/** The card's footer while it works: the latest step, how many, and for how long. */
export function progressLine(step: string, steps: number, elapsedMs: number): string {
  const doing = step ? `${step[0]!.toUpperCase()}${step.slice(1)}` : "Thinking";
  const count = steps ? ` · ${steps} step${steps === 1 ? "" : "s"}` : "";
  return `${doing}${count} · ${formatElapsed(elapsedMs)}`;
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * The card that opens each turn: which agent, which model, where, and (in plain words) what it's
 * doing now. A new card after the reply says Done, Stopped or Couldn't finish, replacing it, so
 * the reply itself needs no footer.
 */
export class WorkingCard {
  private message: Message | undefined;
  private readonly embed: EmbedBuilder;
  private steps = 0;
  private step = "";
  private lastEdit = 0;
  private pending: NodeJS.Timeout | undefined;
  private ticker: NodeJS.Timeout | undefined;
  private readonly startedAt = Date.now();
  private ended = false;

  constructor(
    private readonly channel: CardChannel,
    private readonly details: { agent: string; model: string; project: string; note?: string },
  ) {
    this.embed = new EmbedBuilder().setColor(COLORS.working).setTitle("Working").setFooter({ text: STARTING });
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
    this.ticker = setInterval(() => this.schedule(), TICK_MS);
    this.ticker.unref?.();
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
    if (this.ticker) clearInterval(this.ticker);
    const title = { done: "Done", stopped: "Stopped", failed: "Couldn't finish" }[outcome];
    const steps = this.steps ? ` · ${this.steps} step${this.steps === 1 ? "" : "s"}` : "";
    const outcomeCard = new EmbedBuilder(this.embed.toJSON())
      .setColor(COLORS[outcome])
      .setTitle(title)
      .setFooter({ text: `${took}${steps}${outcome === "done" ? " · mention me to continue" : ""}` });
    // The outcome goes below the reply, where people are reading, and the working card above it
    // goes away. If posting fails, the working card shows the outcome instead.
    const finished = await this.channel.send({ embeds: [outcomeCard], allowedMentions: { parse: [] } }).catch(() => undefined);
    if (finished) await this.message?.delete().catch(() => {});
    else await this.message?.edit({ embeds: [outcomeCard] }).catch(() => {});
  }

  /** Removes the card without an outcome, for a turn that starts over at once. */
  async discard() {
    this.ended = true;
    if (this.pending) clearTimeout(this.pending);
    if (this.ticker) clearInterval(this.ticker);
    await this.message?.delete().catch(() => {});
  }

  private schedule(now = false) {
    if (this.ended || this.pending) return;
    const wait = now ? 0 : Math.max(0, this.lastEdit + EDIT_EVERY_MS - Date.now());
    this.pending = setTimeout(() => {
      this.pending = undefined;
      if (this.ended) return;
      this.lastEdit = Date.now();
      const elapsed = Date.now() - this.startedAt;
      // The hint stays until there's progress to show in its place.
      if (this.step || elapsed >= TICK_MS) this.embed.setFooter({ text: progressLine(this.step, this.steps, elapsed) });
      void this.message?.edit({ embeds: [this.embed] }).catch(() => {});
    }, wait);
    this.pending.unref?.();
  }
}
