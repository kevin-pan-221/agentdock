import { plainMentions } from "./names.js";

/**
 * Agents write Markdown for a terminal or an IDE. This reshapes what Discord can't show: tables
 * become lists, links to local files become short paths, and "@name" becomes a real mention.
 */
export interface FormatOptions {
  /** The directory the agent works in; paths are shown from it onward, e.g. `shieldy/src/a.ts`. */
  project?: string | null;
  /** Names an agent may write after "@", and the mention each becomes. */
  mentions?: { name: string; mention: string }[];
}

const FENCE = /^\s*```/;

export function toDiscord(text: string, options: FormatOptions = {}): string {
  const out: string[] = [];
  const lines = plainMentions(text).split("\n");
  let inCode = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (FENCE.test(line)) {
      inCode = !inCode;
      out.push(line);
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }
    // A table is a header row, a |---| row, then body rows.
    if (isRow(line) && isDivider(lines[index + 1])) {
      const header = cells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && isRow(lines[index]!)) rows.push(cells(lines[index++]!));
      index--;
      out.push(...rows.map((row) => tableItem(header, row)).map((item) => prose(item, options)));
      continue;
    }
    out.push(prose(line, options));
  }
  return out.join("\n");
}

function isRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.length > 1 && trimmed.slice(1).includes("|");
}

function isDivider(line: string | undefined): boolean {
  return line !== undefined && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/** One table row as a list item: the first cell in bold, the rest after it. */
function tableItem(header: string[], row: string[]): string {
  const [first = "", ...rest] = row;
  const lead = first.startsWith("**") ? first : first ? `**${first}**` : "";
  const others = rest.filter(Boolean);
  // Two-column tables read as "label: value"; wider ones list the values.
  if (header.length === 2) return `- ${lead}${others.length ? `: ${others.join(" ")}` : ""}`;
  return `- ${[lead, ...others].filter(Boolean).join(" · ")}`;
}

function prose(line: string, options: FormatOptions): string {
  // URL paths can contain the project's name too. Keep them out of local-path and
  // mention rewriting, including URLs inside Markdown links and autolinks.
  return line.split(/(https?:\/\/[^\s<>`]+)/gi)
    .map((part, index) => index % 2 ? part : localProse(part, options))
    .join("");
}

function localProse(line: string, options: FormatOptions): string {
  let text = line
    // [label](file:///abs/path#L3-L5) or [label](/abs/path) → `short/path:3-5`
    .replace(/\[([^\]\n]*)\]\(((?:file:\/\/)?\/[^)\s]+)\)/g, (_, _label: string, target: string) => `\`${shortPath(target, options.project)}\``)
    // a bare file:///abs/path
    .replace(/(?<!`)file:\/\/(\/[^\s)>\]`]+)/g, (_, target: string) => `\`${shortPath(target, options.project)}\``);
  if (options.project) {
    // Any other absolute path into the project starts from the project's name.
    const name = escape(options.project);
    text = text.replace(new RegExp(String.raw`(?:/[\w.@~+-]+)+/(${name}(?:/[\w.@~+/-]*)?)(?=[\s"'\`),:;]|$)`, "g"), "$1");
  }
  // A name only counts whole: "@lee" must not catch the start of "@lee-agents" or "@lee.park".
  for (const { name, mention } of [...(options.mentions ?? [])].sort((a, b) => b.name.length - a.name.length))
    text = text.replace(new RegExp(String.raw`(^|[^\w<])@${escape(name)}(?![\w']|[-.]\w)`, "gi"), `$1${mention}`);
  return text;
}

/** `file:///Users/me/code/shieldy/src/a.ts#L3-L5` → `shieldy/src/a.ts:3-5` */
export function shortPath(target: string, project: string | null | undefined): string {
  let path = target.replace(/^file:\/\//, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep it as written.
  }
  const [file = path, fragment] = path.split("#");
  const lines = fragment?.match(/^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/);
  const at = lines ? `:${lines[1]}${lines[2] && lines[2] !== lines[1] ? `-${lines[2]}` : ""}` : "";
  const marker = project ? `/${project}/` : undefined;
  let short = file;
  if (marker && file.includes(marker)) short = file.slice(file.lastIndexOf(marker) + 1);
  else if (project && file.endsWith(`/${project}`)) short = project;
  else short = file.replace(/^\/(?:Users|home)\/[^/]+\//, "~/");
  return `${short}${at}`;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
