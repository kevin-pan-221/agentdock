/** Discord allows 2,000 characters per message; leave room for a reopened code fence. */
export const MESSAGE_LIMIT = 1900;

const FENCE = /^\s*(```+)(\S*)/;

/**
 * Splits text into Discord-sized messages on line boundaries. A code block cut by a split is
 * closed at the end of one message and reopened, with its language, at the start of the next.
 */
export function splitMessage(text: string, limit = MESSAGE_LIMIT): string[] {
  const chunks: string[] = [];
  let current = "";
  let openFence: { marks: string; lang: string } | null = null;

  const push = () => {
    if (!current.trim()) {
      current = "";
      return;
    }
    chunks.push(openFence ? `${current}\n${openFence.marks}` : current);
    current = openFence ? `${openFence.marks}${openFence.lang}\n` : "";
  };

  for (const rawLine of text.split("\n")) {
    let line = rawLine;
    // A single line longer than a message is cut into pieces.
    while (line.length > limit - 8) {
      if (current) push();
      current += line.slice(0, limit - 8);
      line = line.slice(limit - 8);
      push();
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > limit - (openFence ? openFence.marks.length + 1 : 0) && current) {
      push();
      current = current ? `${current}${line}` : line;
    } else {
      current = candidate;
    }
    const fence = FENCE.exec(line);
    if (fence) openFence = openFence ? null : { marks: fence[1] ?? "```", lang: fence[2] ?? "" };
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

export interface Editable {
  edit(content: string): Promise<unknown>;
}

export interface MessageSink {
  send(content: string): Promise<Editable>;
}

/**
 * Streams an agent's reply into Discord: one message is edited as text arrives, and a new one
 * starts whenever the current one is full. Edits are throttled to stay inside rate limits.
 */
export class LiveReply {
  private buffer = "";
  /** A line shown under the reply while the agent works, replaced rather than appended. */
  private statusLine: string | undefined;
  private message: Editable | undefined;
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();

  /** Everything the agent said, as it said it, for anything that reads the reply afterwards. */
  private said = "";

  constructor(
    private readonly sink: MessageSink,
    private readonly intervalMs = 1500,
    /** Reshapes text for Discord before it's shown; must leave already-shaped text as it is. */
    private readonly shape: (text: string) => string = (text) => text,
  ) {}

  get text(): string {
    return this.said;
  }

  append(text: string) {
    this.buffer += text;
    this.said += text;
    this.schedule();
  }

  /** Shows (or clears) the one live status line under the reply, e.g. what the agent is doing now. */
  status(line: string | undefined) {
    this.statusLine = line?.replace(/\n/g, " ");
    this.schedule();
  }

  /** Adds a small grey line that stays, such as the footer. */
  note(line: string) {
    const lead = this.buffer && !this.buffer.endsWith("\n") ? "\n" : "";
    this.buffer += `${lead}-# ${line.replace(/\n/g, " ")}\n`;
    this.schedule();
  }

  /** Writes everything so far, so a prompt that follows appears after it. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.writing = this.writing.then(() => this.write()).catch(() => {});
    return this.writing;
  }

  async finish(footer?: string): Promise<void> {
    this.statusLine = undefined;
    if (footer) this.note(footer);
    await this.flush();
  }

  private schedule() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.intervalMs);
  }

  private async write() {
    const chunks = splitMessage(this.shape(this.buffer));
    const status = this.statusLine ? `-# ${this.statusLine}` : "";
    if (!chunks.length) {
      if (!status) return;
      chunks.push("");
    }
    // Every chunk but the last is complete: finish it and move on to a fresh message.
    while (chunks.length > 1) {
      const full = chunks.shift()!;
      if (this.message) await this.message.edit(full);
      else await this.sink.send(full);
      this.message = undefined;
      this.buffer = chunks.join("\n");
    }
    // The status line rides on the newest message only and never becomes part of the text.
    const last = status ? (chunks[0] ? `${chunks[0]}\n${status}` : status) : chunks[0]!;
    if (this.message) await this.message.edit(last);
    else this.message = await this.sink.send(last);
  }
}
