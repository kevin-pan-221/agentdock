import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Where files people attach are saved, inside the thread's directory so agents can read them without asking. */
export const UPLOADS = join(".agentdock", "uploads");
/** Discord's upload limit for a bot in a server without boosts. */
export const MAX_SHARE_BYTES = 10 * 1024 * 1024;
const MAX_SAVE_BYTES = 25 * 1024 * 1024;
/** Names that usually hold keys or credentials; hidden files (.env, .ssh) are refused before this. */
const SECRET_NAME = /\.(?:pem|key|p12|pfx|keystore|jks)$|^id_(?:rsa|ed25519|ecdsa|dsa)|credential|secret/i;

export interface Attachment {
  name: string;
  url: string;
  size: number;
}

/**
 * Saves files people attached to a request into `folder`'s uploads, under their own names, and
 * returns their paths relative to it. Only Discord's own file hosts are fetched.
 */
export async function saveAttachments(folder: string, files: Attachment[], download: typeof fetch = fetch): Promise<{ saved: string[]; problems: string[] }> {
  const saved: string[] = [];
  const problems: string[] = [];
  const dir = join(folder, UPLOADS);
  for (const file of files) {
    const name = safeName(file.name);
    if (file.size > MAX_SAVE_BYTES) {
      problems.push(`\`${name}\` is over ${MAX_SAVE_BYTES / 1024 / 1024} MB`);
      continue;
    }
    let host = "";
    try {
      host = new URL(file.url).hostname;
    } catch {
      // Not a URL; refused below.
    }
    if (host !== "cdn.discordapp.com" && host !== "media.discordapp.net") {
      problems.push(`\`${name}\` isn't a Discord upload`);
      continue;
    }
    try {
      const response = await download(file.url);
      if (!response.ok) throw new Error(`Discord answered ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > MAX_SAVE_BYTES) throw new Error(`it's over ${MAX_SAVE_BYTES / 1024 / 1024} MB`);
      mkdirSync(dir, { recursive: true });
      keepOutOfGit(folder);
      const target = unusedPath(dir, name);
      writeFileSync(target, data);
      saved.push(relative(folder, target));
    } catch (error) {
      problems.push(`\`${name}\` couldn't be downloaded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { saved, problems };
}

/**
 * A file an agent asked to post, read from inside `folder`. Returns why not, as a phrase, for
 * anything outside it (symlinks included), hidden, named like a key, or too big for Discord.
 */
export function readShared(folder: string, path: string): { name: string; data: Buffer } | string {
  const root = realpathSync(folder);
  let full: string;
  try {
    full = realpathSync(resolve(root, path));
  } catch {
    return "there's no such file";
  }
  const inside = relative(root, full);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return "it's outside this thread's directory";
  const fromUploads = inside.startsWith(UPLOADS + sep);
  if (!fromUploads && inside.split(sep).some((part) => part.startsWith("."))) return "hidden files aren't shared";
  if (SECRET_NAME.test(basename(full))) return "it looks like it holds a key or credentials";
  const stats = statSync(full);
  if (!stats.isFile()) return "it isn't a file";
  if (stats.size > MAX_SHARE_BYTES) return `it's over Discord's ${MAX_SHARE_BYTES / 1024 / 1024} MB limit`;
  return { name: basename(full), data: readFileSync(full) };
}

/** Keeps AgentDock's own folder in a repo (uploads, logs) out of git, without touching the repo's .gitignore. */
export function keepOutOfGit(folder: string) {
  const ignore = join(folder, ".agentdock", ".gitignore");
  if (existsSync(ignore)) return;
  mkdirSync(join(folder, ".agentdock"), { recursive: true });
  writeFileSync(ignore, "*\n");
}

function safeName(name: string): string {
  const cleaned = basename(name).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "");
  return cleaned.slice(-100) || "file";
}

function unusedPath(dir: string, name: string): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n++) {
    const candidate = join(dir, n === 1 ? name : `${stem}-${n}${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
}
