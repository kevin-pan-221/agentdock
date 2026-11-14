/**
 * The few things people say to an agent that AgentDock handles itself instead of passing on.
 * A phrase only counts when it is the whole message, so "stop using tabs and fix lint" still
 * goes to the agent.
 */
export type Intent =
  | { kind: "stop" }
  | { kind: "status" }
  /** No directory: show the picker. */
  | { kind: "switch"; directory?: string }
  | { kind: "create"; directory: string };

const NAME = String.raw`[\`"']?([\w][\w.-]*)[\`"']?`;
const FOLDER = String.raw`(?:directory|folder|dir|repo|project)`;

const PATTERNS: [RegExp, (match: RegExpMatchArray) => Intent][] = [
  [/^(?:stop|cancel|abort|halt|never ?mind|stop (?:it|that|working))$/i, () => ({ kind: "stop" })],
  [
    /^(?:status|progress|what(?:'s| is) (?:your|the) (?:status|progress)|what are you (?:doing|working on|up to)|how(?:'s| is) it going|how far along are you|are you done(?: yet)?)$/i,
    () => ({ kind: "status" }),
  ],
  [
    new RegExp(String.raw`^(?:new|create|make)(?: a)?(?: new)? ${FOLDER}(?: called| named)? ${NAME}$`, "i"),
    (match) => ({ kind: "create", directory: match[1]! }),
  ],
  [
    new RegExp(String.raw`^(?:work|switch|move|go|change)(?: over)? (?:in|to|into) (?:the )?${NAME}(?: ${FOLDER})?(?: instead)?$`, "i"),
    (match) => ({ kind: "switch", directory: match[1]! }),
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
