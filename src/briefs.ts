/**
 * Briefs this bot's agents handed other people's agents, per thread, so a report can be matched
 * to the brief it answers. A helper's card replies to the brief it's working on (see WorkingCard),
 * which is how its report says which one; without that (an older bot), a helper with one open
 * brief is taken to answer it. Kept in memory only: after a restart, reports go on unmatched.
 */

export interface Brief {
  helperId: string;
  /** The helper as the lead mentioned it, e.g. "@lee-agents". */
  helper: string;
  leadId: string;
  /** The lead's messages that carried the brief; the helper's card replies to one of them. */
  messageIds: string[];
  sentAt: number;
  /** A line of the brief, for telling it apart from others. */
  gist: string;
  state: "open" | "reported" | "stopped";
}

/** What a report means for the lead: pass it on with a note, or not at all (its brief was stopped). */
export type ReportMatch = { stopped: Brief } | { note?: string };

/** A thread's newest briefs are enough to match reports; older ones drop off. */
const KEEP = 20;

export class Briefs {
  private readonly byThread = new Map<string, Brief[]>();

  sent(threadId: string, brief: Omit<Brief, "state">) {
    const list = [...(this.byThread.get(threadId) ?? []), { ...brief, state: "open" as const }];
    this.byThread.set(threadId, list.slice(-KEEP));
  }

  /** Stops a lead's open briefs (to one helper, or all), so a late report on one doesn't restart work. */
  stop(threadId: string, leadId?: string, helperId?: string): Brief[] {
    const stopped = (this.byThread.get(threadId) ?? []).filter(
      (brief) => brief.state === "open" && (!leadId || brief.leadId === leadId) && (!helperId || brief.helperId === helperId),
    );
    for (const brief of stopped) brief.state = "stopped";
    return stopped;
  }

  /** Whether this bot ever briefed that helper here, so its messages are worth matching. */
  briefed(threadId: string, helperId: string): boolean {
    return (this.byThread.get(threadId) ?? []).some((brief) => brief.helperId === helperId);
  }

  open(threadId: string, leadId?: string): Brief[] {
    return (this.byThread.get(threadId) ?? []).filter((brief) => brief.state === "open" && (!leadId || brief.leadId === leadId));
  }

  /**
   * A helper reported. `replyTargets` are the messages its bot's recent cards reply to, newest
   * first. Returns the brief it stopped answering, or a note for the lead when it isn't obvious
   * which brief this answers.
   */
  report(threadId: string, helperId: string, replyTargets: string[], now = Date.now()): ReportMatch {
    const its = (this.byThread.get(threadId) ?? []).filter((brief) => brief.helperId === helperId);
    if (!its.length) return {};
    const target = replyTargets.find((id) => its.some((brief) => brief.messageIds.includes(id)));
    const answered = target ? its.findLast((brief) => brief.messageIds.includes(target)) : undefined;
    if (answered?.state === "stopped") return { stopped: answered };
    const open = its.filter((brief) => brief.state === "open" && brief !== answered);
    if (!answered) {
      if (open.length === 1) open[0]!.state = "reported";
      if (open.length < 2) return {};
      return { note: `You have ${open.length} open briefs to ${open[0]!.helper} here (${open.map((brief) => describe(brief, now)).join("; ")}); this report doesn't say which it answers.` };
    }
    answered.state = "reported";
    // With only ever one brief to this helper, there's nothing to tell apart.
    if (its.length === 1) return {};
    const still = open.length
      ? ` Your ${open.length === 1 ? "other brief" : `${open.length} other briefs`} to it (${open.map((brief) => describe(brief, now)).join("; ")}) ${open.length === 1 ? "is" : "are"} still open; this report doesn't answer ${open.length === 1 ? "it" : "them"}.`
      : "";
    return { note: `This is ${answered.helper}'s report on your brief from ${describe(answered, now)}.${still}` };
  }
}

function describe(brief: Brief, now: number): string {
  return `${ago(now - brief.sentAt)}, "${brief.gist}"`;
}

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}

/** The paragraph of a reply that mentions this helper, clipped: which part of the reply its brief was. */
export function briefGist(text: string, helper: string): string {
  const paragraphs = text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const mentioning = paragraphs.find((paragraph) => paragraph.toLowerCase().includes(helper.toLowerCase())) ?? paragraphs[0] ?? "";
  const line = mentioning.replace(/\s+/g, " ");
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
}
