import { accessSync, constants, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * Finds a command line tool the way a person would expect: on PATH, and also where installers
 * and Node version managers put it. A CLI installed with npm under one nvm Node version isn't on
 * PATH while another version is active, which is the usual reason `npx` can't see it.
 */
export function findCommand(name: string, home = homedir(), path = process.env.PATH ?? ""): string | undefined {
  const names = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of [...path.split(delimiter).filter(Boolean), ...installDirs(home)])
    for (const file of names) if (runnable(join(dir, file))) return join(dir, file);
  return undefined;
}

/**
 * A command setting: a path is used as given; a bare name, or nothing (meaning `name`), is
 * looked for with findCommand.
 */
export function resolveCommand(given: string | undefined, name: string, home?: string, path?: string): string | undefined {
  if (given && /[\\/]/.test(given)) return runnable(given) ? given : undefined;
  return findCommand(given ?? name, home, path);
}

export function runnable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where installers and version managers put command line tools, newest Node versions first. */
function installDirs(home: string): string[] {
  const versions = (root: string, bin: string[]) => {
    try {
      return readdirSync(root)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((version) => join(root, version, ...bin));
    } catch {
      return [];
    }
  };
  return [
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".volta", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".npm-global", "bin"),
    ...versions(join(home, ".nvm", "versions", "node"), ["bin"]),
    ...versions(join(home, ".local", "share", "fnm", "node-versions"), ["installation", "bin"]),
    ...versions(join(home, "Library", "Application Support", "fnm", "node-versions"), ["installation", "bin"]),
  ];
}
