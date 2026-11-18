import { parseIntent } from "./intents.js";

/**
 * The directory for work that needs no repo, like a question or a conversation: a private
 * scratch folder. Folder names starting with "." are never directories, so this can't clash.
 */
export const NO_DIRECTORY = ".none";

/** How a directory is named in messages. */
export function directoryLabel(project: string): string {
  return project === NO_DIRECTORY ? "no directory" : `\`${project}\``;
}

/** "none": the work needs no directory. */
export function meansNoDirectory(text: string): boolean {
  return /^none$/i.test(text.trim().replace(/[.!]+$/, "").replace(/^`|`$/g, ""));
}

/** How many directories the question lists by number; the rest are answered by name. */
export const LISTED = 15;

/**
 * A reply to "which directory?", read exactly: a number from the list it was asked with
 * (`choices`), a directory's name, `none`, or a new one ("new my-app"). Anything else is no answer,
 * so a request never lands somewhere by a guess.
 */
export function readDirectoryAnswer(text: string, choices: string[], projects: string[]): { project: string } | { create: string } | undefined {
  const reply = text.trim().replace(/[.!]+$/, "").replace(/^`|`$/g, "");
  if (meansNoDirectory(reply)) return { project: NO_DIRECTORY };
  if (/^\d+$/.test(reply)) {
    const chosen = choices[Number(reply) - 1];
    return chosen ? { project: chosen } : undefined;
  }
  const created = /^new(?: (?:directory|folder|dir|repo|project))?(?: called| named)? [`"']?([\w][\w.-]*)[`"']?$/i.exec(reply);
  if (created) return { create: created[1]! };
  const intent = parseIntent(reply);
  if (intent?.kind === "create") return { create: intent.directory };
  const wanted = (intent?.kind === "switch" && intent.directory) || reply;
  if (meansNoDirectory(wanted)) return { project: NO_DIRECTORY };
  const exact = projects.find((project) => project.toLowerCase() === wanted.toLowerCase());
  return exact ? { project: exact } : undefined;
}

/** The question asked in a new task's thread, listing `choices` by number; `total` counts them all. */
export function directoryQuestion(choices: string[], total = choices.length): string {
  return [
    "Which directory is this task in? Every agent in this thread works there. Reply with one of these:",
    "- `none`: no directory, for work that doesn't need one",
    "- `new my-app`: a new directory, called whatever follows `new`",
    ...choices.map((project, index) => `${index + 1}. \`${project}\``),
    ...(total > choices.length ? [`-# Or any of the other ${total - choices.length} by name.`] : []),
  ].join("\n");
}
