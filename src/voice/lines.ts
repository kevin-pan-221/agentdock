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

/** When an agent finishes or can't: its name, the moment, and where. Never what it wrote. */
export function spokenOutcome(agent: string, project: string, outcome: "done" | "failed"): string {
  return `${agent} ${outcome === "done" ? "is done" : "couldn't finish"}${where(project)}.`;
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
/** A spoken line is still meant for the ear: a sentence or two. */
const MAX_SPOKEN = 300;

/** What an agent in a voice call is told once: how to say something aloud. */
export const VOICE_NOTE = `I'm in a voice call with the person, reading out your questions and approvals and saying when you finish. To say something aloud there yourself, such as what you found or what you need, put it on a line of its own that starts with ${SPOKEN_MARKER}, a sentence or two of plain speech. That line shows in the thread too; nothing else you write is read out.`;

/** The lines of a reply its agent marked to be heard, outside code, as they should be heard. */
export function spokenLines(agent: string, text: string): string[] {
  const lines: string[] = [];
  let inCode = false;
  for (const line of text.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) inCode = !inCode;
    const marked = inCode ? null : /^\s*(?:[-*>]\s*)?🔊\s*(.+)$/u.exec(line);
    // A link read out letter by letter helps no one; the thread has it.
    const said = marked && speakable(marked[1]!.replace(/https?:\/\/\S+/g, "a link"), MAX_SPOKEN);
    if (said) lines.push(`${agent}: ${said}`);
  }
  return lines;
}
