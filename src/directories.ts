import { parseIntent } from "./intents.js";

/** Directory names that are also everyday words need saying explicitly ("in api"), not just mentioning. */
const MIN_IMPLICIT_LENGTH = 4;
/** How many of an agent's latest directories must agree before a new thread goes there unasked. */
const RECENT = 3;

/**
 * The directory for work that needs no repo, like a question or a conversation: a private
 * scratch folder. Folder names starting with "." are never directories, so this can't clash.
 */
export const NO_DIRECTORY = ".none";

/** How a directory is named in messages. */
export function directoryLabel(project: string): string {
  return project === NO_DIRECTORY ? "no directory" : `\`${project}\``;
}

/** "none", "no repo", "doesn't matter": the work needs no directory. */
export function meansNoDirectory(text: string): boolean {
  const reply = text.trim().toLowerCase().replace(/[.!]+$/, "");
  return /^(?:none|no|nope|nah|nowhere|n\/?a|skip|no (?:directory|folder|dir|repo|project|need)|not needed|doesn'?t matter|does not matter|it doesn'?t need one|just chat(?:ting)?|anywhere|any)$/.test(reply);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `name` appears whole in `text`: not as part of "shieldy-v2" or "api.ts". */
function mentions(text: string, name: string): boolean {
  return new RegExp(String.raw`(?<![\w.-])${escape(name)}(?![\w-]|\.\w)`, "i").test(text);
}

/**
 * The directory a request names, if it names exactly one: "fix the login bug in shieldy",
 * "`api`: add a test", "in the web repo". A name said with "in", "on", a backtick or "repo"
 * always counts; a bare mention counts when it's the only directory mentioned and isn't short.
 */
export function namedDirectory(text: string, projects: string[]): string | undefined {
  const lower = new Map(projects.map((project) => [project.toLowerCase(), project]));
  const explicit = new RegExp(
    String.raw`(?:\b(?:in|on|inside|within|into|from|for) (?:the )?[\`"']?([\w][\w.-]*)[\`"']?)|(?:\`([\w][\w.-]*)\`)|(?:\b([\w][\w.-]*) (?:repo|directory|folder|project|codebase)\b)`,
    "gi",
  );
  const said = new Set<string>();
  for (const match of text.matchAll(explicit)) {
    const name = (match[1] ?? match[2] ?? match[3])?.replace(/[.-]+$/, "").toLowerCase();
    const project = name && lower.get(name);
    if (project) said.add(project);
  }
  if (said.size === 1) return [...said][0];
  if (said.size > 1) return undefined;
  const bare = projects.filter((project) => project.length >= MIN_IMPLICIT_LENGTH && mentions(text, project));
  return bare.length === 1 ? bare[0] : undefined;
}

/**
 * A reply to "which directory?": a directory's name, or a new one ("new my-app", "new directory
 * my-app"). `loose` also takes a sentence naming one ("the web one"); a message that mentions the
 * bot isn't read loosely, since it may be a new request that happens to name a directory.
 */
export function readDirectoryAnswer(text: string, projects: string[], loose = true): { project: string } | { create: string } | undefined {
  const reply = text.trim().replace(/[.!]+$/, "").replace(/^`|`$/g, "");
  if (meansNoDirectory(reply)) return { project: NO_DIRECTORY };
  const created = /^new(?: (?:directory|folder|dir|repo|project))?(?: called| named)? [`"']?([\w][\w.-]*)[`"']?$/i.exec(reply);
  if (created) return { create: created[1]! };
  const intent = parseIntent(reply);
  if (intent?.kind === "create") return { create: intent.directory };
  const wanted = (intent?.kind === "switch" && intent.directory) || reply;
  const exact = projects.find((project) => project.toLowerCase() === wanted.toLowerCase());
  if (exact) return { project: exact };
  if (!loose) return undefined;
  const named = namedDirectory(reply, projects) ?? projects.find((project) => mentions(reply, project));
  return named ? { project: named } : undefined;
}

/**
 * Where a new thread can go unasked: the directory of the agent's latest threads, when they all
 * agree. Someone switching between repos gets asked instead of landing in the wrong one.
 * `latest` is the agent's directories, newest thread first.
 */
export function recentDirectory(latest: (string | null)[], projects: string[]): string | undefined {
  const recent = latest.filter((project): project is string => Boolean(project)).slice(0, RECENT);
  const [first] = recent;
  return first && projects.includes(first) && recent.every((project) => project === first) ? first : undefined;
}

/** The question asked in a thread when it isn't clear where an agent should work. */
export function directoryQuestion(agentName: string, projects: string[], mention: string): string {
  const shown = projects.slice(0, 12).map((project) => `\`${project}\``);
  const more = projects.length > shown.length ? `, and ${projects.length - shown.length} more` : "";
  return [
    `Which directory should **${agentName}** work in? Reply with its name, \`none\` if this doesn't need one, or \`new my-app\` for a new one.`,
    `-# ${projects.length ? `Recently changed: ${shown.join(", ")}${more}.` : "There are no directories yet."} Next time you can name it in your request ("${mention} fix the login bug in ${projects[0] ?? "my-app"}").`,
  ].join("\n");
}
