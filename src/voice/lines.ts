import type { ApprovalRequest, Question } from "../agents/types.js";
import { NO_DIRECTORY } from "../directories.js";
import { maskSecrets } from "../secrets.js";

/** What the bot says aloud. Short enough to follow by ear; the thread has the full card. */
const MAX_DETAIL = 90;
const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** "in shieldy web" for a directory, read the way a person would say it. */
function where(project: string): string {
  return project === NO_DIRECTORY ? "" : ` in ${project.replace(/[-_.]+/g, " ")}`;
}

/** Text as it should be heard: secrets masked, markdown dropped, cut at a word when long. */
function speakable(text: string, max = MAX_DETAIL): string {
  const plain = maskSecrets(text).replace(/[`*_~#>|]/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max)}, and so on`;
}

/** When an agent can't finish, it can't say so itself. Finishing is its own to announce, or not. */
export function spokenFailure(agent: string, project: string): string {
  return `${agent} couldn't finish${where(project)}.`;
}

/** An approval card, read out: what the agent wants to do and how to answer. */
export function spokenApproval(agent: string, project: string, request: ApprovalRequest): string {
  const detail = speakable(request.detail);
  const wants =
    request.kind === "command" ? `wants to run ${detail}` : request.kind === "edit" ? `wants to change ${detail}` : `wants to ${request.title.toLowerCase()}${detail ? `: ${detail}` : ""}`;
  return `${agent} ${wants}${where(project)}. Yes, no, or always?`;
}

/** An agent's question, read out with its options by number, as they're answered in the thread. */
export function spokenQuestions(agent: string, questions: Question[]): string {
  const [first, ...rest] = questions;
  if (!first) return `${agent} needs you.`;
  const options = first.options.map((option, i) => `${NUMBERS[i] ?? i + 1}, ${speakable(option.label, 40)}.`).join(" ");
  const pick = first.multiSelect ? " Pick any." : "";
  const more = rest.length ? ` And ${rest.length} more question${rest.length === 1 ? "" : "s"} in the thread.` : "";
  return `${agent} asks: ${speakable(first.question, 140)}${options ? ` ${options}` : ""}${pick}${more}`;
}

/** Opens a line an agent wants read aloud in a voice call; the line stays in the thread too. */
export const SPOKEN_MARKER = "🔊";
/** Room for a short speech someone asked for, not for a whole reply read out. */
const MAX_SPOKEN = 1200;

/** What an agent in a voice call is told once: how to say something aloud. */
export const VOICE_NOTE = [
  `I'm in a voice call with the people here. I read out your questions and approvals, and say so if you can't finish; nothing else you write is heard unless you say it.`,
  `To speak, start a paragraph with ${SPOKEN_MARKER}: everything up to the next blank line is read aloud, and it shows in the thread as well, so don't also write it out as text.`,
  `The voice follows the language you write in. For another voice or accent, put a language tag right after the marker: ${SPOKEN_MARKER}[en-GB] for British English, ${SPOKEN_MARKER}[en-IN] for Indian English, or ${SPOKEN_MARKER}[zh] for a Chinese voice, which reads English with a Chinese accent.`,
  `Speak when it's worth hearing in the call: a result someone is waiting on, something you need from someone, or whatever someone asks you to say. Talk as you would in the call, in plain sentences with no lists or markdown, short unless asked for more. Stay quiet for routine progress and for replies that are only for the thread.`,
].join(" ");

/** `🔊[en-GB]`: the marker with the voice it asks for, as a tag like "en-GB" or "zh". */
const VOICE_TAG = String.raw`\[([A-Za-z]{2,3}(?:[-_][A-Za-z]{2})?)\]`;

/** "EN_gb" → "en-GB". */
function voiceTag(raw: string): string {
  const [language, region] = raw.split(/[-_]/);
  return region ? `${language!.toLowerCase()}-${region.toUpperCase()}` : language!.toLowerCase();
}

/** The marker's voice tag is for the voice, not for people reading the thread. */
export function withoutVoiceTags(text: string): string {
  return text.replace(new RegExp(`${SPOKEN_MARKER}\\s*${VOICE_TAG}`, "gu"), SPOKEN_MARKER);
}

/**
 * What a reply's agent marked to be heard, as it should be heard: each paragraph that opens with
 * the marker, outside code, up to the next blank line, with the voice it asked for if any.
 */
export function spokenLines(agent: string, text: string): { line: string; voice?: string }[] {
  const spoken: string[][] = [];
  const voices: (string | undefined)[] = [];
  let speaking: string[] | undefined;
  let inCode = false;
  for (const line of text.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inCode = !inCode;
      speaking = undefined;
      continue;
    }
    const marked = inCode ? null : new RegExp(String.raw`^\s*(?:[-*>]\s*)?${SPOKEN_MARKER}\s*(?:${VOICE_TAG}\s*)?(.*)$`, "u").exec(line);
    if (marked) {
      spoken.push((speaking = [marked[2]!]));
      voices.push(marked[1] && voiceTag(marked[1]));
    }
    else if (!line.trim() || inCode) speaking = undefined;
    else speaking?.push(line.replace(/^\s*(?:[-*>]|\d+[.)])\s+/, ""));
  }
  return spoken.flatMap((paragraph, index) => {
    // A link read out letter by letter helps no one; the thread has it.
    const said = speakable(paragraph.join(" ").replace(/https?:\/\/\S+/g, "a link"), MAX_SPOKEN);
    const voice = voices[index];
    return said ? [{ line: `${agent}: ${said}`, ...(voice ? { voice } : {}) }] : [];
  });
}
