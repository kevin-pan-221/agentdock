import type { Store } from "./store.js";

/**
 * Briefs this bot's agents handed other people's agents, per thread, so a report can be matched
 * to the brief it answers. A helper's card replies to the brief it's working on (see WorkingCard),
 * which is how its report says which one; without that (an older bot), a helper with one open
 * brief is taken to answer it. Kept in the store, so a restart doesn't forget who was asked for what:
 * a bot that did would take a report for new work, and answer it.
 */

export interface Brief {
  /** The helper's bot. One bot's agents share it, each with a brief of its own. */
  helperId: string;
  /** The helper as the lead mentioned it, e.g. "@lee-agents". */
  helper: string;
  leadId: string;
  /** Who the work is for. */
  userId: string;
  /** When the lead's turn that sent it started, which tells one turn's briefs from the next one's. */
  turn: number;
  /** The lead's messages that carried the brief; the helper's card replies to one of them. */
  messageIds: string[];
  sentAt: number;
  /** A line of the brief, for telling it apart from others. */
  gist: string;
  /** `overdue`: the lead was told it went quiet, so nothing waits for it any more; a late report still counts. */
  state: "open" | "reported" | "stopped" | "overdue";
}

/** What a report means for the lead: pass it on with a note, or not at all (its brief was stopped). */
export type ReportMatch = { stopped: Brief } | { note?: string };

/** A thread's newest briefs are enough to match reports; older ones drop off. */
const KEEP = 20;

export class Briefs {
  constructor(private readonly store: Pick<Store, "setting" | "setSetting" | "settingsStartingWith">) {}

  private list(threadId: string): Brief[] {
    return JSON.parse(this.store.setting(`briefs:${threadId}`) ?? "[]") as Brief[];
  }

  private save(threadId: string, list: Brief[]) {
    this.store.setSetting(`briefs:${threadId}`, JSON.stringify(list.slice(-KEEP)));
  }

  /**
   * Records a brief; true when it's new. A turn records one as soon as it's posted and again as
   * the reply grows, which adds the later messages and keeps whatever became of it meanwhile.
   */
  sent(threadId: string, brief: Omit<Brief, "state">): boolean {
    const list = this.list(threadId);
    const same = list.find((other) => other.turn === brief.turn && other.leadId === brief.leadId && other.helper === brief.helper);
    if (same) Object.assign(same, { messageIds: brief.messageIds, gist: brief.gist });
    else list.push({ ...brief, state: "open" });
    this.save(threadId, list);
    return !same;
  }

  /** Ends a lead's open briefs (to one helper's bot, or all) in `state`; `before` spares those of the turn that started then. */
  end(threadId: string, state: Exclude<Brief["state"], "open">, leadId: string, helperId?: string, before = Infinity): Brief[] {
    const list = this.list(threadId);
    const ended = list.filter((brief) => brief.state === "open" && brief.leadId === leadId && (!helperId || brief.helperId === helperId) && brief.turn < before);
    for (const brief of ended) brief.state = state;
    if (ended.length) this.save(threadId, list);
    return ended;
  }

  /** Another agent leads now, so what a lead's helpers owe is owed to it. */
  passOn(threadId: string, leadId: string, nextId: string) {
    const list = this.list(threadId);
    for (const brief of list) if (brief.leadId === leadId) brief.leadId = nextId;
    this.save(threadId, list);
  }

  /** Every open brief sent since then, with its thread: what a bot that restarted still waits on. */
  since(time: number): { threadId: string; brief: Brief }[] {
    return this.store.settingsStartingWith("briefs:").flatMap(({ key }) => {
      const threadId = key.slice("briefs:".length);
      return this.open(threadId).filter((brief) => brief.sentAt >= time).map((brief) => ({ threadId, brief }));
    });
  }

  /** Whether this bot ever briefed that helper here, so its messages are worth matching. */
  briefed(threadId: string, helperId: string): boolean {
    return this.list(threadId).some((brief) => brief.helperId === helperId);
  }

  open(threadId: string, leadId?: string): Brief[] {
    return this.list(threadId).filter((brief) => brief.state === "open" && (!leadId || brief.leadId === leadId));
  }

  /**
   * A helper reported. `replyTargets` are the messages its bot's recent cards reply to, newest
   * first. Returns the brief it stopped answering, or a note for the lead when it isn't obvious
   * which brief this answers. `provider` ("codex") is which of the bot's agents wrote it, when known,
   * since one message can brief several.
   */
  report(threadId: string, helperId: string, replyTargets: string[], provider?: string, now = Date.now()): ReportMatch {
    const list = this.list(threadId);
    const match = this.match(list.filter((brief) => brief.helperId === helperId), replyTargets, provider, now);
    this.save(threadId, list);
    return match;
  }

  private match(its: Brief[], replyTargets: string[], provider: string | undefined, now: number): ReportMatch {
    if (!its.length) return {};
    const target = replyTargets.find((id) => its.some((brief) => brief.messageIds.includes(id)));
    const matching = target ? its.filter((brief) => brief.messageIds.includes(target)) : [];
    const answered =
      matching.findLast((brief) => provider && brief.helper.toLowerCase().endsWith(`-${provider}`)) ?? matching.findLast((brief) => brief.state === "open") ?? matching.at(-1);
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
      ? ` Your ${open.length === 1 ? "other brief" : `${open.length} other briefs`} to it (${open.map((brief) => `${brief.helper === answered.helper ? "" : `${brief.helper}, `}${describe(brief, now)}`).join("; ")}) ${open.length === 1 ? "is" : "are"} still open; this report doesn't answer ${open.length === 1 ? "it" : "them"}.`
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
