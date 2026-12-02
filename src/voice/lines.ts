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
