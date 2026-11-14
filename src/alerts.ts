import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { TextChannel } from "discord.js";
import type { Store } from "./store.js";

const run = promisify(execFile);

export const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

/**
 * Accepts `owner/name` or anything pasted from GitHub: a repo, PR or file URL, or a clone URL.
 * Returns `owner/name`, or undefined when it isn't a GitHub repository.
 */
export function parseRepo(input: string): string | undefined {
  const text = input.trim().replace(/^<|>$/g, "");
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:[/?#].*)?$/i.exec(text) ??
    /^git@github\.com:([\w.-]+)\/([\w.-]+?)$/i.exec(text) ??
    /^([\w.-]+)\/([\w.-]+)$/.exec(text);
  if (!match) return undefined;
  const repo = `${match[1]}/${match[2]!.replace(/\.git$/i, "")}`;
  return REPO_PATTERN.test(repo) ? repo : undefined;
}
export const ALERT_EVENTS = ["pull_request", "pull_request_review", "pull_request_review_comment"];

export class AlertError extends Error {}

/** Runs the local GitHub CLI, which uses the owner's own `gh auth login`. */
export type GhRunner = (args: string[]) => Promise<string>;

export const gh: GhRunner = async (args) => {
  try {
    const { stdout } = await run("gh", args, { timeout: 30_000 });
    return stdout;
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === "ENOENT") throw new AlertError("The GitHub CLI (`gh`) isn't installed on this machine.");
    const detail = (error.stderr ?? error.message).trim();
    // GitHub answers 404 rather than 403 when the login lacks the webhook scope.
    if (/admin:repo_hook/.test(detail))
      throw new AlertError(
        "The GitHub login on AgentDock's machine can't add webhooks (to let it, run `gh auth refresh -h github.com -s admin:repo_hook` there).",
      );
    if (/\b(404|403)\b/.test(detail))
      throw new AlertError("GitHub said no: either the repository name is wrong or the GitHub login on AgentDock's machine isn't an admin of it.");
    throw new AlertError(`GitHub said: ${detail.split("\n").slice(-2).join(" ")}`);
  }
};

/**
 * Sends a repository's pull request activity to #alerts. GitHub posts straight to a Discord
 * channel webhook's `/github` endpoint, so nothing here needs to be reachable from the internet.
 */
export class Alerts {
  constructor(
    private readonly store: Store,
    private readonly runGh: GhRunner = gh,
  ) {}

  /**
   * Adds the webhook through the GitHub CLI when it can. When it can't (no `gh`, a login without
   * the webhook scope, or not an admin of the repo), returns what to paste into the repository's
   * settings instead, which works with any GitHub account that administers the repo.
   */
  async connect(
    input: string,
    channel: TextChannel,
  ): Promise<
    | { outcome: "connected"; repo: string }
    | { outcome: "already"; repo: string }
    | { outcome: "manual"; repo: string; reason: string; payloadUrl: string; settingsUrl: string }
  > {
    const repo = parseRepo(input);
    if (!repo) throw new AlertError("Paste the repository's GitHub link, or write it as `owner/name`.");
    if (this.store.alertHook(repo) !== undefined) return { outcome: "already", repo };
    const url = await this.webhookUrl(channel);
    try {
      await this.addHook(repo, url);
      return { outcome: "connected", repo };
    } catch (error) {
      if (!(error instanceof AlertError)) throw error;
      return { outcome: "manual", repo, reason: error.message, payloadUrl: `${url}/github`, settingsUrl: `https://github.com/${repo}/settings/hooks/new` };
    }
  }

  private async addHook(repo: string, url: string) {
    const args = [
      "api",
      "--method",
      "POST",
      `repos/${repo}/hooks`,
      "-f",
      "name=web",
      "-F",
      "active=true",
      "-f",
      `config[url]=${url}/github`,
      "-f",
      "config[content_type]=json",
      ...ALERT_EVENTS.flatMap((event) => ["-f", `events[]=${event}`]),
    ];
    const created = JSON.parse(await this.runGh(args)) as { id?: number };
    if (typeof created.id !== "number") throw new AlertError("GitHub didn't return a webhook ID.");
    this.store.setAlertHook(repo, created.id);
  }

  async disconnect(input: string): Promise<boolean> {
    const repo = parseRepo(input) ?? input;
    const hookId = this.store.alertHook(repo);
    if (hookId === undefined) return false;
    try {
      await this.runGh(["api", "--method", "DELETE", `repos/${repo}/hooks/${hookId}`]);
    } catch (error) {
      // Already deleted on GitHub: forget it here too.
      if (!(error instanceof AlertError && /404|Not Found/.test(error.message))) throw error;
    }
    this.store.removeAlertHook(repo);
    return true;
  }

  repos(): string[] {
    return this.store.alertRepos();
  }

  /** Reuses the bot's webhook on #alerts, creating one the first time. */
  private async webhookUrl(channel: TextChannel): Promise<string> {
    const savedId = this.store.setting("alertsWebhookId");
    const hooks = await channel.fetchWebhooks();
    const existing = savedId ? hooks.get(savedId) : undefined;
    if (existing?.url) return existing.url;
    const created = await channel.createWebhook({ name: "GitHub", reason: "Pull request alerts" });
    this.store.setSetting("alertsWebhookId", created.id);
    return created.url;
  }
}
