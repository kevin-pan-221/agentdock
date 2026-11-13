import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";

export interface Project {
  name: string;
  path: string;
}

/**
 * The folders agents may work in: every non-hidden folder directly inside PROJECTS_DIR. Discord
 * users only ever pick a name from this list, never a path. Without PROJECTS_DIR, the bot's own
 * folder is the one project.
 */
export class Projects {
  constructor(
    private readonly root: string | undefined,
    private readonly fallback: string = process.cwd(),
  ) {}

  /** Most recently changed first, so the likeliest picks fit in a 25-option menu. */
  list(): Project[] {
    if (!this.root) return [{ name: basename(this.fallback), path: this.fallback }];
    let entries;
    try {
      entries = readdirSync(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => this.find(entry.name))
      .filter((project): project is Project & { changed: number } => project !== undefined)
      .sort((a, b) => b.changed - a.changed)
      .map(({ name, path }) => ({ name, path }));
  }

  /** The project with this name, if it is still a folder inside the root. */
  get(name: string): Project | undefined {
    const found = this.find(name);
    return found && { name: found.name, path: found.path };
  }

  private find(name: string): (Project & { changed: number }) | undefined {
    if (!this.root) return name === basename(this.fallback) ? { name, path: this.fallback, changed: 0 } : undefined;
    if (!name || name.startsWith(".") || name.includes("/") || name.includes(sep)) return undefined;
    try {
      const path = join(this.root, name);
      const stats = statSync(path);
      if (!stats.isDirectory()) return undefined;
      // A symlink pointing outside the root would leave the fence.
      const root = realpathSync(this.root);
      if (!realpathSync(path).startsWith(root + sep)) return undefined;
      return { name, path, changed: stats.mtimeMs };
    } catch {
      return undefined;
    }
  }
}
