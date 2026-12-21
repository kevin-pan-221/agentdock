import type { Store } from "./store.js";

/** A provider's message for running out of usage, as opposed to any other failure. */
const OUT = /usage limit|quota|hit your limit|limit reached|out of (?:credits|usage)/i;
/** How long an agent counts as out when its provider doesn't say. */
const UNSAID_MS = 60 * 60_000;

/**
 * When an agent whose turn failed with `error` has usage again, from what its provider said
 * ("Resets in 1h44m", "try again at 3:22 PM", "resets 5pm"); undefined when it didn't run out.
 */
export function usageBack(error: string, now = Date.now()): number | undefined {
  if (!OUT.test(error)) return undefined;
  const span = /resets? in\s+(?:(\d+)h)?\s*(?:(\d+)m)?/i.exec(error);
  if (span?.[1] || span?.[2]) return now + (Number(span[1] ?? 0) * 60 + Number(span[2] ?? 0)) * 60_000;
  const at = /(?:try again at|resets?(?: at)?)\s+(?:([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2})(?::(\d\d))?\s*([ap]m)/i.exec(error);
  if (at) {
    const [, monthDay, year, hour, minute = "00", half] = at;
    let when = Date.parse(`${monthDay ? `${monthDay}, ${year}` : new Date(now).toDateString()} ${hour}:${minute} ${half}`);
    // A time with no day is the next time it comes round.
    if (!monthDay && when <= now) when += 24 * 60 * 60_000;
    if (!Number.isNaN(when)) return when;
  }
  return now + UNSAID_MS;
}

/** How much longer an agent is out of usage; undefined when it isn't. */
export function outOfUsage(store: Pick<Store, "setting">, agentId: string, now = Date.now()): number | undefined {
  const left = Number(store.setting(`usageBack:${agentId}`) ?? 0) - now;
  return left > 0 ? left : undefined;
}
