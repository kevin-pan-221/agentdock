/** The titles of the card an AgentDock bot posts when an agent's turn ends. */
const OUTCOMES = new Set(["Done", "Stopped", "Couldn't finish"]);
/** How long the other bot has to stay quiet before its report counts as whole, without an outcome card. */
export const REPORT_QUIET_MS = 8_000;
const POLL_MS = 2_000;
const MAX_WAIT_MS = 120_000;

/** What a report-collecting step needs of a message. */
export interface ReportPiece {
  content: string;
  createdTimestamp: number;
  embeds: readonly { title?: string | null }[];
}

/**
 * Another bot's agent posts a report as several messages, and may mention this bot in more than
 * one of them. Waits for all of it, so it's one hand-off: until that bot posts its outcome card
 * (the end of the turn), or has been quiet for a while, or a couple of minutes at most. `later`
 * is the same bot's messages in the thread since the first; returns the other pieces' text.
 */
export async function collectReport(
  first: ReportPiece,
  later: () => Promise<ReportPiece[]>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
): Promise<{ pieces: ReportPiece[]; waitedMs: number; ended: boolean }> {
  const started = now();
  for (;;) {
    await sleep(POLL_MS);
    const pieces = [...(await later().catch(() => []))].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const ended = pieces.some((piece) => piece.embeds.some((embed) => OUTCOMES.has(embed.title ?? "")));
    const lastAt = Math.max(first.createdTimestamp, ...pieces.map((piece) => piece.createdTimestamp));
    if (ended || now() - lastAt >= REPORT_QUIET_MS || now() - started >= MAX_WAIT_MS)
      // Its notes ("-# … waits for …") are about the bot, not part of what the agent said.
      return { pieces: pieces.filter((piece) => piece.content.split("\n").some((line) => line.trim() && !line.startsWith("-# "))), waitedMs: now() - started, ended };
  }
}
