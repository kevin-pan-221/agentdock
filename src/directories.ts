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
 * (`choices`), a directory's name, `none`, a new one ("new my-app") or a GitHub repo to copy
 * ("clone owner/repo"). Anything else is no answer,
 * so a request never lands somewhere by a guess.
 */
export function readDirectoryAnswer(text: string, choices: string[], projects: string[]): { project: string } | { create: string } | { clone: string } | undefined {
  const reply = text.trim().replace(/[.!]+$/, "").replace(/^`|`$/g, "");
  if (meansNoDirectory(reply)) return { project: NO_DIRECTORY };
  if (/^\d+$/.test(reply)) {
    const chosen = choices[Number(reply) - 1];
    return chosen ? { project: chosen } : undefined;
  }
  // "clone owner/repo" or a GitHub link: copy a repo that isn't on this machine yet.
  const cloned = /^clone\s+<?(\S+?)>?$/i.exec(reply);
  if (cloned) return { clone: cloned[1]! };
  const created = /^new(?: (?:directory|folder|dir|repo|project))?(?: called| named)? [`"']?([\w][\w.-]*)[`"']?$/i.exec(reply);
  if (created) return { create: created[1]! };
  const intent = parseIntent(reply);
  if (intent?.kind === "create") return { create: intent.directory };
  const exact = projects.find((project) => project.toLowerCase() === reply.toLowerCase());
  return exact ? { project: exact } : undefined;
}

/**
 * The question asked in a new task's thread, listing `choices` by number; `total` counts them all.
 * `who` is the asking agent's @name: other people's bots may be asking too, each with its own list.
 */
export function directoryQuestion(choices: string[], total = choices.length, who?: string): string {
  return [
    `Which directory is this task in${who ? ` for ${who}` : ""}? Every agent here on this bot works there. Reply with one of these:`,
    "- `none`: no directory, for work that doesn't need one",
    "- `new my-app`: a new directory, called whatever follows `new`",
    "- `clone owner/repo`: copy a GitHub repo here, with this machine's GitHub login",
    // A blank line keeps Discord from running the numbered directories into the list above.
    ...(choices.length ? ["", ...choices.map((project, index) => `${index + 1}. \`${project}\``)] : []),
    ...(total > choices.length ? [`-# Or any of the other ${total - choices.length} by name.`] : []),
  ].join("\n");
}
