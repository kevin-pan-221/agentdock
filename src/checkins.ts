/**
 * Hearing back from other people's agents. A helper's report wakes the lead by mentioning it;
 * silence wakes no one. So after a brief, this bot looks at what the helper has posted since:
 * nothing at all means its bot is likely offline or on old code, and a finished card with no
 * report means it forgot to report. Either way the lead hears once, instead of waiting forever.
 */

const OUTCOMES = new Set(["Done", "Stopped", "Couldn't finish"]);
/** The note a helper posts when it joins a request and waits for the lead: not an answer to a brief. */
const JOIN_NOTE = / is in, and starts when .+ hands it a part\.$/;

export interface Seen {
  authorId: string;
  content: string;
  createdTimestamp: number;
  embeds: { title?: string | null }[];
}

export type HelperState = { state: "reported" | "silent" | "working" } | { state: "finished"; outcome: string };

/** Where a helper stands, from the thread's messages since the brief (any order). */
export function helperState(messages: Seen[], helperId: string, since: number, mentionsUs: (content: string) => boolean): HelperState {
  const its = messages
    .filter((message) => message.authorId === helperId && message.createdTimestamp >= since && !JOIN_NOTE.test(message.content))
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  if (its.some((message) => mentionsUs(message.content))) return { state: "reported" };
  if (!its.length) return { state: "silent" };
  const outcome = its
    .flatMap((message) => message.embeds)
    .map((embed) => embed.title ?? "")
    .findLast((title) => OUTCOMES.has(title));
  return outcome ? { state: "finished", outcome } : { state: "working" };
}

/** What the lead is told, once, when a helper goes quiet or finishes without a word. */
export function checkInText(helper: string, state: HelperState, waited: string): string {
  if (state.state === "finished")
    return `${helper} finished (its card says ${state.outcome}) but didn't mention you with a report. Read what it posted above and judge it as you would a report, then carry on. Mention it again only if you need more from it.`;
  return `${helper} hasn't answered your brief after ${waited}: nothing from it in this thread, so its bot may be offline or running old code. Don't mention it again for now. Do its part yourself or hand it to another agent, and tell the person it didn't respond.`;
}
