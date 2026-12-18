import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Message } from "discord.js";
import type { ToolImage } from "../agents/types.js";
import type { Changes } from "../changes.js";
import { NO_DIRECTORY } from "../directories.js";

interface Upload {
  attachment: Buffer;
  name: string;
}

export interface CardChannel {
  send(options: {
    embeds: EmbedBuilder[];
    files?: Upload[];
    components?: ActionRowBuilder<ButtonBuilder>[];
    reply?: { messageReference: string; failIfNotExists: false };
    allowedMentions: { parse: []; repliedUser: false };
  }): Promise<Message>;
}

const COLORS = { working: 0x5865f2, waiting: 0xf0b232, done: 0x23a55a, stopped: 0x80848e, failed: 0xda373c };
/** Discord rate-limits edits; the step line only needs to be roughly current. */
const EDIT_EVERY_MS = 3_000;
/** A slow step (a long web search, a big build) still shows time passing, so it doesn't read as stuck. */
const TICK_MS = 30_000;
/** Each new screenshot is an upload, so the card shows the latest one at most this often. */
const SCREENSHOT_EVERY_MS = 10_000;
/** Bigger pictures than this are skipped rather than risk Discord refusing the edit. */
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const SCREENSHOT_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const STARTING = "Follow-ups wait until this finishes";

/** The Skip button under a card whose agent was heard in a voice call; Discord caps an ID at 100. */
export const SKIP_PREFIX = "voice:skip:";
export const skipId = (speaker: string) => `${SKIP_PREFIX}${speaker}`.slice(0, 100);

/** The Stop button on a working card; the rest of its ID says which turn (see `turnId` in the router). */
export const STOP_PREFIX = "stop:";

const button = (id: string, label: string, emoji: string) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(ButtonStyle.Secondary));

/** What a turn changed, for its finished card: "Changed 3 files, +40 −12 · `fix/login`, not pushed". */
export function changedLine({ files, added, removed, branch, state, url }: Changes): string {
  const lines = added || removed ? `, +${added} −${removed}` : "";
  const name = branch ? `\`${branch}\`` : "";
  const where = url ? `[${name}](${url})` : [name, ...(state === "pushed" ? [] : [state])].filter(Boolean).join(", ");
  return `Changed ${files} file${files === 1 ? "" : "s"}${lines}${where ? ` · ${where}` : ""}`;
}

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
  /** The latest browser screenshot, and whether the card hasn't shown it yet. */
  private screen: Upload | undefined;
  private screenIsNew = false;
  private lastScreen = 0;

  constructor(
    private readonly channel: CardChannel,
    /** `replyTo`: the message the card answers (another agent's brief), shown above it on Discord. */
    private readonly details: { agent: string; model: string; project: string; note?: string; replyTo?: string; turnId: string },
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
    this.message = await this.channel.send({ embeds: [this.embed], components: [button(`${STOP_PREFIX}${this.details.turnId}`, "Stop", "⏹️")], ...this.answering() }).catch(() => undefined);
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

  /** What the agent's browser shows now; the card keeps only the latest. */
  screenshot(image: ToolImage) {
    const extension = SCREENSHOT_TYPES[image.mediaType];
    if (!extension || image.data.length > MAX_SCREENSHOT_BYTES) return;
    this.screen = { attachment: image.data, name: `screen.${extension}` };
    this.screenIsNew = true;
    this.schedule(false, this.lastScreen + SCREENSHOT_EVERY_MS);
  }

  waiting(isWaiting: boolean) {
    this.embed.setColor(isWaiting ? COLORS.waiting : COLORS.working).setTitle(isWaiting ? "Waiting for an answer" : "Working");
    this.schedule(true);
  }

  /** `spoke`: the agent's name, when it was heard in a voice call, for a button that cuts it off. */
  async end(outcome: "done" | "stopped" | "failed", took: string, { spoke, changes }: { spoke?: string; changes?: Changes } = {}) {
    this.ended = true;
    if (this.pending) clearTimeout(this.pending);
    if (this.ticker) clearInterval(this.ticker);
    const title = { done: "Done", stopped: "Stopped", failed: "Couldn't finish" }[outcome];
    const steps = this.steps ? ` · ${this.steps} step${this.steps === 1 ? "" : "s"}` : "";
    const outcomeCard = new EmbedBuilder(this.embed.toJSON())
      .setColor(COLORS[outcome])
      .setTitle(title)
      .setFooter({ text: `${took}${steps}${outcome === "done" ? " · mention me to continue" : ""}` });
    if (changes) outcomeCard.setDescription(`${this.embed.data.description}\n${changedLine(changes)}`);
    // The outcome goes below the reply, where people are reading, and the working card above it
    // goes away. If posting fails, the working card shows the outcome instead.
    // The last screenshot stays with the outcome, since the working card that showed it goes.
    const files = this.screen ? [this.screen] : [];
    if (this.screen) outcomeCard.setImage(`attachment://${this.screen.name}`);
    const components = spoke ? [button(skipId(spoke), "Skip", "⏭️")] : [];
    const finished = await this.channel.send({ embeds: [outcomeCard], files, components, ...this.answering() }).catch(() => undefined);
    if (finished) await this.message?.delete().catch(() => {});
    else await this.message?.edit({ embeds: [outcomeCard], files, components, attachments: [] }).catch(() => {});
  }

  /** A reply never pings: the brief's bot would take the card for a mention. */
  private answering() {
    const { replyTo } = this.details;
    return {
      ...(replyTo ? { reply: { messageReference: replyTo, failIfNotExists: false as const } } : {}),
      allowedMentions: { parse: [] as [], repliedUser: false as const },
    };
  }

  /** Removes the card without an outcome, for a turn that starts over at once. */
  async discard() {
    this.ended = true;
    if (this.pending) clearTimeout(this.pending);
    if (this.ticker) clearInterval(this.ticker);
    await this.message?.delete().catch(() => {});
  }

  /** Edits the card soon: at once, or once edits (and, for a screenshot, `notBefore`) allow. */
  private schedule(now = false, notBefore = 0) {
    if (this.ended || this.pending) return;
    const wait = now ? 0 : Math.max(0, this.lastEdit + EDIT_EVERY_MS - Date.now(), notBefore - Date.now());
    this.pending = setTimeout(() => {
      this.pending = undefined;
      if (this.ended) return;
      this.lastEdit = Date.now();
      const elapsed = Date.now() - this.startedAt;
      // The hint stays until there's progress to show in its place.
      if (this.step || elapsed >= TICK_MS) this.embed.setFooter({ text: progressLine(this.step, this.steps, elapsed) });
      const screen = this.screenIsNew && Date.now() - this.lastScreen >= SCREENSHOT_EVERY_MS ? this.screen : undefined;
      if (screen) {
        this.screenIsNew = false;
        this.lastScreen = Date.now();
        this.embed.setImage(`attachment://${screen.name}`);
      }
      // `attachments: []` drops the previous screenshot as the new one goes up.
      void this.message?.edit({ embeds: [this.embed], ...(screen ? { files: [screen], attachments: [] } : {}) }).catch(() => {});
      if (this.screenIsNew) this.schedule(false, this.lastScreen + SCREENSHOT_EVERY_MS);
    }, wait);
    this.pending.unref?.();
  }
}
