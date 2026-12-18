import type { Provider } from "./agents/types.js";

/**
 * The few things people say to an agent that AgentDock handles itself instead of passing on.
 * A phrase only counts when it is the whole message, so "stop using tabs and fix lint" still
 * goes to the agent.
 */
export type Intent =
  | { kind: "stop" }
  /** Appreciation: answered with a heart, without spending an agent turn on it. */
  | { kind: "thanks" }
  | { kind: "status" }
  /** The settings panel, for the bot or, said to one agent's @name, for that agent. */
  | { kind: "settings" }
  /** Into or out of the voice channel the person is in, to hear when agents finish or need them. */
  | { kind: "join" }
  | { kind: "leave" }
  /** Stops what the bot is saying in the call, and what's waiting to be said; it stays in the call. */
  | { kind: "quiet" }
  /** Makes the agent it's said to the thread's supervisor. */
  | { kind: "supervise" }
  /** Shows the directory picker; a thread only moves by answering it. */
  | { kind: "switch" }
  | { kind: "create"; directory: string };

const NAME = String.raw`[\`"']?([\w][\w.-]*)[\`"']?`;
const FOLDER = String.raw`(?:directory|folder|dir|repo|project)`;

// "bro stop", "i said stop", "stop this now": what people type when an agent won't stop.
const FILLER = String.raw`(?:(?:bro|ok(?:ay)?|yo|hey|pls|please|just|i said|no)[,!.]*\s+)*`;
const STOP = String.raw`(?:stop|cancel|abort|halt|never ?mind)(?:\s+(?:it|that|this|working|everything|all|now|right now|pls|please|bro))*`;

/** "stop, and …" or "please stop and …": stop first, then this is the next request. */
export function startsWithStop(text: string): boolean {
  return new RegExp(String.raw`^${FILLER}${STOP}\s*(?:[,.!;]+\s*(?:and\s+)?|\s+and\s+)\S`, "i").test(text.trim());
}

const PATTERNS: [RegExp, (match: RegExpMatchArray) => Intent][] = [
  [new RegExp(String.raw`^${FILLER}${STOP}[\s!.]*$`, "i"), () => ({ kind: "stop" })],
  [
    /^(?:thanks?(?: you)?(?: so much)?|thx|ty|tysm|ty ?vm|cheers|nice(?: work| job| one)?|great(?: work| job)?|good (?:job|work|bot)|well done|awesome|amazing|perfect|love it|lgtm|looks good(?: to me)?|🙏|❤️|👍|🎉)(?: [!.]*)?$/iu,
    () => ({ kind: "thanks" }),
  ],
  [
    /^(?:status|progress|what(?:'s| is) (?:your|the) (?:status|progress)|what are you (?:doing|working on|up to)|how(?:'s| is) it going|how far along are you|are you done(?: yet)?)$/i,
    () => ({ kind: "status" }),
  ],
  [/^(?:open )?(?:the |your )?(?:settings|permissions)$/i, () => ({ kind: "settings" })],
  [/^(?:join|join (?:the |my |this )?(?:voice|call|vc)|come (?:to|into) (?:the |my )?(?:voice|call|vc))$/i, () => ({ kind: "join" })],
  [/^(?:leave|leave (?:the )?(?:voice|call|vc)|hang up|disconnect)$/i, () => ({ kind: "leave" })],
  [/^(?:quiet|hush|shh+|be quiet|shut up|stop talking|stop speaking|mute)$/i, () => ({ kind: "quiet" })],
  [/^(?:take over|supervise|you(?:'re| are) (?:the )?supervisor(?: now)?)$/i, () => ({ kind: "supervise" })],
  [
    new RegExp(String.raw`^(?:new|create|make)(?: a)?(?: new)? ${FOLDER}(?: called| named)? ${NAME}$`, "i"),
    (match) => ({ kind: "create", directory: match[1]! }),
  ],
  [
    new RegExp(String.raw`^(?:(?:switch|change|pick|choose)(?: the| a)? ${FOLDER}s?|which ${FOLDER}(?: are you (?:in|using))?)$`, "i"),
    () => ({ kind: "switch" }),
  ],
];

export function parseIntent(text: string): Intent | undefined {
  const message = text.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  for (const [pattern, intent] of PATTERNS) {
    const match = message.match(pattern);
    if (match) return intent(match);
  }
  return undefined;
}

const AGENT_WORDS: Record<string, Provider> = {
  claude: "claude",
  "claude code": "claude",
  codex: "codex",
  antigravity: "antigravity",
  gemini: "antigravity",
};
const AGENT = "(claude code|claude|codex|antigravity|gemini)";

/**
 * A bot can hold several agents. "use codex" switches the thread to one; "codex: fix the test"
 * (or "codex, …") switches and gives it the request in one go; "codex and antigravity: compare
 * approaches" gives the request to both, side by side in the same thread.
 */
export function parseAgentChoice(text: string): { providers: Provider[]; rest: string } | undefined {
  const message = text.trim();
  const only = new RegExp(`^(?:use|switch to|with) ${AGENT}[.!]?$`, "i").exec(message);
  if (only) return { providers: [AGENT_WORDS[only[1]!.toLowerCase()]!], rest: "" };
  const several = new RegExp(`^${AGENT}((?:\\s*(?:,|&|\\+|and|,\\s*and)\\s*${AGENT})+)\\s*:\\s+([\\s\\S]+)$`, "i").exec(message);
  if (several) {
    const names = [several[1]!, ...[...several[2]!.matchAll(new RegExp(AGENT, "gi"))].map((match) => match[1]!)];
    return { providers: [...new Set(names.map((name) => AGENT_WORDS[name.toLowerCase()]!))], rest: several.at(-1)!.trim() };
  }
  const lead = new RegExp(`^(?:use |with )?${AGENT}\\s*[:,]\\s+([\\s\\S]+)$`, "i").exec(message);
  if (lead) return { providers: [AGENT_WORDS[lead[1]!.toLowerCase()]!], rest: lead[2]!.trim() };
  return undefined;
}
