/** Discord allows 2,000 characters per message; leave room for a reopened code fence. */
export const MESSAGE_LIMIT = 1900;
/** A run of steps shows its latest ones; a long run would otherwise fill the thread. */
const SHOWN_STEPS = 8;
/** Discord rate-limits edits; a growing list of steps only needs to be roughly current. */
const STEP_EDIT_MS = 2_000;

interface Steps {
  lines: string[];
  message?: Editable;
  shown: number;
  timer?: NodeJS.Timeout;
}

/** The latest steps of a run as small grey lines, with a count of the earlier ones. */
export function stepsText(lines: string[]): string {
  const hidden = lines.length - SHOWN_STEPS;
  return [...(hidden > 0 ? [`${hidden} earlier step${hidden === 1 ? "" : "s"}`] : []), ...lines.slice(-SHOWN_STEPS)].map((line) => `-# ${line}`).join("\n");
}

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
  /** The posted message's ID, so what a reply posted can be told apart in the thread later. */
  id?: string;
  edit(content: string): Promise<unknown>;
}

export interface MessageSink {
  /** `files` are paths the agent asked to post, relative to where it works. */
  send(content: string, files?: string[]): Promise<Editable>;
}

/**
 * Posts an agent's reply the way a person types: each finished paragraph goes out as a new
 * message once the agent pauses, nothing is edited afterwards, and the footer rides on the last
 * message. Code blocks are never cut in the middle. Tool steps between paragraphs are the
 * exception: each run of them is one small grey message, edited as steps are added.
 */
export class ChatReply {
  /** Text not posted yet. */
  private pending = "";
  /** Everything the agent said, as it said it, for anything that reads the reply afterwards. */
  private said = "";
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  /** Whether anything has been posted yet; the first paragraph goes out without waiting. */
  private posted = false;
  /** Tool steps since the agent last wrote, shown together in one message that grows. */
  private steps: Steps | undefined;

  constructor(
    private readonly sink: MessageSink,
    /** How long the agent must pause before finished paragraphs are posted. */
    private readonly idleMs = 1000,
    /** Reshapes text for Discord just before it's posted. */
    private readonly shape: (text: string) => string = (text) => text,
    /** Runs before each post, e.g. to look up names the text mentions. */
    private readonly prepare: (text: string) => Promise<void> = async () => {},
  ) {}

  get text(): string {
    return this.said;
  }

  append(text: string) {
    if (text.trim()) this.endSteps();
    this.pending += text;
    this.said += text;
    // The first finished paragraph shows right away, so people see the agent answer; after that,
    // paragraphs go out at pauses, or in pieces when a long stretch has none.
    const done = paragraphEnd(this.pending);
    if (done > 0 && (!this.posted || done > 1500)) void this.post(false);
    else this.schedule();
  }

  /** A small grey line of its own, such as where the agent is working. */
  note(line: string) {
    const lead = this.pending && !this.pending.endsWith("\n\n") ? "\n\n" : "";
    this.pending += `${lead}-# ${line.replace(/\n/g, " ")}\n\n`;
    this.schedule();
  }

  /** A tool step, already shaped for Discord ("Running `npm test`"). Steps in a row share a message. */
  step(line: string) {
    const steps = this.steps;
    if (steps) {
      steps.lines.push(line.replace(/\n/g, " "));
      steps.timer ??= setTimeout(() => this.showSteps(steps), STEP_EDIT_MS);
      return;
    }
    const started: Steps = { lines: [line.replace(/\n/g, " ")], shown: 0 };
    this.steps = started;
    // What the agent wrote before the step goes out first, so the step shows under it.
    void this.post(true);
    this.writing = this.writing
      .then(async () => {
        started.shown = started.lines.length;
        started.message = await this.sink.send(stepsText(started.lines));
        this.posted = true;
        if (started.lines.length > started.shown) this.showSteps(started);
      })
      .catch(() => {});
  }

  /** Posts everything so far, so a prompt that follows appears after it. */
  flush(): Promise<void> {
    this.endSteps();
    return this.post(true);
  }

  async finish(footer?: string): Promise<void> {
    this.endSteps();
    if (footer) this.pending = `${this.pending.trimEnd()}\n-# ${footer}`;
    await this.post(true);
  }

  /** Brings a run's message up to date with its steps. */
  private showSteps(steps: Steps) {
    if (steps.timer) clearTimeout(steps.timer);
    steps.timer = undefined;
    if (!steps.message || steps.shown === steps.lines.length) return;
    steps.shown = steps.lines.length;
    void steps.message.edit(stepsText(steps.lines)).catch(() => {});
  }

  /** The agent wrote or stopped, so the next step starts a new message below. */
  private endSteps() {
    if (this.steps) this.showSteps(this.steps);
    this.steps = undefined;
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.post(false);
    }, this.idleMs);
  }

  private take(cut: number): string {
    const part = this.pending.slice(0, cut).trim();
    this.pending = this.pending.slice(cut);
    return part;
  }

  /** Posts whole paragraphs, or everything when `all`. */
  private post(all: boolean): Promise<void> {
    if (all && this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    // Taken now, not when earlier posts are through, so a step or text that comes next posts after it.
    const part = this.take(all ? this.pending.length : paragraphEnd(this.pending));
    if (!part) return this.writing;
    this.posted = true;
    this.writing = this.writing
      .then(async () => {
        await this.prepare(part);
        // Taken out before shaping, which would shorten an absolute path into the project.
        const { text, files } = takeAttachments(part);
        const chunks = text ? splitMessage(this.shape(text)) : [];
        if (!chunks.length && files.length) chunks.push("");
        for (const [index, chunk] of chunks.entries()) await this.sink.send(chunk, index === chunks.length - 1 && files.length ? files : undefined);
      })
      .catch(() => {});
    return this.writing;
  }
}

/** `[attach: out/chart.png]` on a line of its own, outside code: a file the agent wants posted. */
export function takeAttachments(text: string): { text: string; files: string[] } {
  const files: string[] = [];
  const kept: string[] = [];
  let inCode = false;
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) inCode = !inCode;
    const marker = inCode ? null : /^\s*\[attach:\s*`?([^\]`\n]+?)`?\s*\]\s*$/i.exec(line);
    if (marker) files.push(marker[1]!);
    else kept.push(line);
  }
  return { text: files.length ? kept.join("\n").replace(/\n{3,}/g, "\n\n").trim() : text, files };
}

/** Where the last finished paragraph ends (after a blank line outside code), or 0. */
export function paragraphEnd(text: string): number {
  let inCode = false;
  let end = 0;
  let offset = 0;
  for (const line of text.split("\n")) {
    const next = offset + line.length + 1;
    if (FENCE.test(line)) inCode = !inCode;
    else if (!inCode && line.trim() === "" && offset > 0 && next <= text.length) end = next;
    offset = next;
  }
  return end;
}
