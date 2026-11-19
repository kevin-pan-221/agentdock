import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { APIEmbed, Webhook } from "discord.js";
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
export const ALERT_EVENTS = ["pull_request", "pull_request_review", "pull_request_review_comment", "issues", "push"];

export type AlertErrorKind = "no-gh" | "scope" | "refused" | "other";

export class AlertError extends Error {
  constructor(
    message: string,
    readonly kind: AlertErrorKind = "other",
  ) {
    super(message);
  }
}

/** Runs the local GitHub CLI, which uses the owner's own `gh auth login`. */
export type GhRunner = (args: string[]) => Promise<string>;

export const gh: GhRunner = async (args) => {
  try {
    const { stdout } = await run("gh", args, { timeout: 30_000, maxBuffer: 20_000_000 });
    return stdout;
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === "ENOENT") throw new AlertError("The GitHub CLI (`gh`) isn't installed on this machine.", "no-gh");
    const detail = (error.stderr ?? error.message).trim();
    // GitHub answers 404 rather than 403 when the login lacks the webhook scope.
    if (/admin:repo_hook/.test(detail))
      throw new AlertError(
        "The GitHub login on AgentDock's machine can't add webhooks (to let it, run `gh auth refresh -h github.com -s admin:repo_hook` there).",
        "scope",
      );
    if (/\b(404|403)\b/.test(detail))
      throw new AlertError("GitHub said no: the GitHub login on AgentDock's machine isn't an admin of that repository.", "refused");
    throw new AlertError(`GitHub said: ${detail.split("\n").slice(-2).join(" ")}`);
  }
};

/** What keeps alerts from being instant: Discord (where they'd be posted) or GitHub (the repo). */
export type Blocker = { side: "discord" | "github"; reason: string };

export type ConnectResult =
  | { outcome: "connected"; repo: string; inThread: boolean }
  /** `blocker` is why a watched repo still isn't instant, when connecting again didn't change that. */
  | { outcome: "already"; repo: string; how: "webhook" | "watching"; blocker?: Blocker }
  /**
   * No webhook possible, so the bot polls the repo instead. `manual` is there when this channel
   * could take a webhook an admin of the repo adds by hand, for instant alerts.
   */
  | { outcome: "watching"; repo: string; blocker: Blocker; manual?: { payloadUrl: string; settingsUrl: string } };

/** A channel alerts can go to: any text channel or thread the bot can post in. */
export interface AlertChannel {
  id: string;
  /**
   * Set when alerts go to a thread. Webhooks belong to channels, so GitHub posts through the
   * parent channel's webhook with Discord's `thread_id`, which delivers into the thread.
   */
  threadId?: string;
  /** Set when the bot may create webhooks for this destination, for instant alerts that need no running bot. */
  webhooks?: { channelId: string; fetch(): Promise<Map<string, Webhook>>; create(): Promise<Webhook> };
  /** Why there are no webhooks for it, when there aren't: a Discord permission, or a kind of channel without them. */
  noWebhooks?: string;
}

/** The URL GitHub posts to: Discord's GitHub-compatible endpoint, into the thread when there is one. */
export function githubHookUrl(webhookUrl: string, threadId?: string): string {
  return `${webhookUrl}/github${threadId ? `?thread_id=${threadId}` : ""}`;
}

/**
 * Posts a repository's pull request activity to a channel. Where the owner's GitHub login may
 * add a webhook and the bot may create one in the channel, GitHub posts straight to Discord and
 * no bot needs to be running. Elsewhere, including public repos the owner doesn't administer,
 * the RepoWatcher polls while the bot runs.
 */
export class Alerts {
  constructor(
    private readonly store: Store,
    private readonly runGh: GhRunner = gh,
  ) {}

  async connect(input: string, channel: AlertChannel): Promise<ConnectResult> {
    const repo = parseRepo(input);
    if (!repo) throw new AlertError("Paste the repository's GitHub link, or write it as `owner/name`.");
    const hookId = this.store.alertHook(repo);
    if (hookId !== undefined) {
      // Hooks made before issues and pushes were alerted on pick those up by connecting again.
      await this.runGh(["api", "--method", "PATCH", `repos/${repo}/hooks/${hookId}`, ...ALERT_EVENTS.flatMap((event) => ["-f", `events[]=${event}`])]).catch(() => {});
      return { outcome: "already", repo, how: "webhook" };
    }
    const watching = this.store.watchedRepos().some((watched) => watched.repo === repo);
    if (channel.webhooks) {
      const url = githubHookUrl((await this.webhook(channel.webhooks)).url, channel.threadId);
      const manual = { payloadUrl: url, settingsUrl: `https://github.com/${repo}/settings/hooks/new` };
      try {
        await this.addHook(repo, url, channel.id);
        // Connecting again once that's possible upgrades a watched repo; the watcher stops, so
        // nothing is posted twice.
        this.store.unwatchRepo(repo);
        return { outcome: "connected", repo, inThread: Boolean(channel.threadId) };
      } catch (error) {
        if (!(error instanceof AlertError)) throw error;
        if (error.kind === "no-gh") throw new AlertError("Alerts need the GitHub CLI on my owner's machine: install `gh` there and run `gh auth login`.");
        const blocker: Blocker = { side: "github", reason: error.message };
        if (watching) return { outcome: "already", repo, how: "watching", blocker };
        await this.startWatching(repo, channel.id);
        return { outcome: "watching", repo, blocker, manual };
      }
    }
    const blocker: Blocker = { side: "discord", reason: channel.noWebhooks ?? "I can't create webhooks here." };
    if (watching) return { outcome: "already", repo, how: "watching", blocker };
    await this.startWatching(repo, channel.id);
    return { outcome: "watching", repo, blocker };
  }

  async disconnect(input: string): Promise<boolean> {
    const repo = parseRepo(input) ?? input;
    const watched = this.store.unwatchRepo(repo);
    const hookId = this.store.alertHook(repo);
    if (hookId === undefined) return watched;
    try {
      await this.runGh(["api", "--method", "DELETE", `repos/${repo}/hooks/${hookId}`]);
    } catch (error) {
      // Already deleted on GitHub: forget it here too.
      if (!(error instanceof AlertError && error.kind === "refused")) throw error;
    }
    this.store.removeAlertHook(repo);
    return true;
  }

  /** Every connected repo, where its alerts go, and how they arrive. */
  repos(): { repo: string; channelId: string | null; how: "webhook" | "watching" }[] {
    return [
      ...this.store.alertRepos().map(({ repo, channelId }) => ({ repo, channelId, how: "webhook" as const })),
      ...this.store.watchedRepos().map(({ repo, channelId }) => ({ repo, channelId, how: "watching" as const })),
    ].sort((a, b) => a.repo.localeCompare(b.repo));
  }

  /** The bot's webhook in a channel (a thread's parent, for a thread), made the first time. */
  private async webhook(webhooks: NonNullable<AlertChannel["webhooks"]>): Promise<Webhook> {
    const key = `alertsWebhook:${webhooks.channelId}`;
    const savedId = this.store.setting(key);
    const existing = savedId ? (await webhooks.fetch()).get(savedId) : undefined;
    if (existing?.token) return existing;
    const created = await webhooks.create();
    this.store.setSetting(key, created.id);
    return created;
  }

  private async addHook(repo: string, url: string, channelId: string) {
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
      `config[url]=${url}`,
      "-f",
      "config[content_type]=json",
      ...ALERT_EVENTS.flatMap((event) => ["-f", `events[]=${event}`]),
    ];
    const created = JSON.parse(await this.runGh(args)) as { id?: number };
    if (typeof created.id !== "number") throw new AlertError("GitHub didn't return a webhook ID.");
    this.store.setAlertHook(repo, created.id, channelId);
  }

  /** Starts from the repo's newest event, so connecting doesn't replay old activity. */
  private async startWatching(repo: string, channelId: string) {
    try {
      await this.runGh(["api", `repos/${repo}`, "--jq", ".full_name"]);
    } catch (error) {
      if (error instanceof AlertError && error.kind === "refused")
        throw new AlertError(`Can't find \`${repo}\`, or the GitHub login on AgentDock's machine can't see it.`, "refused");
      throw error;
    }
    const events = JSON.parse(await this.runGh(["api", `repos/${repo}/events?per_page=1`])) as GitHubEvent[];
    this.store.watchRepo(repo, events[0]?.id ?? null, channelId);
  }
}

interface GitHubEvent {
  id: string;
  type: string;
  actor?: { login?: string; avatar_url?: string };
  payload?: {
    action?: string;
    number?: number;
    pull_request?: { number?: number; title?: string; html_url?: string };
    review?: { state?: string; body?: string | null; html_url?: string };
    comment?: { body?: string; html_url?: string };
    issue?: { number?: number; title?: string; html_url?: string; body?: string | null; pull_request?: unknown };
    /** Push events; GitHub's feed may leave out `commits`, so the rest stands without them. */
    ref?: string;
    before?: string;
    head?: string;
    commits?: { sha?: string; message?: string; author?: { name?: string } }[];
    /** How many commits the push had; `commits` lists at most 20. */
    size?: number;
  };
}

interface PullRequest {
  number: number;
  title: string;
  html_url: string;
  merged?: boolean;
  merged_at?: string | null;
  body?: string | null;
}

const COLORS = { opened: 0x2cbe4e, merged: 0x6f42c1, closed: 0xcb2431, review: 0x0366d6, comment: 0x6a737d, push: 0x7289da };
/** After a long gap, post this many of the missed events and summarize the rest. */
const MAX_PER_POLL = 10;

function excerpt(text: string | null | undefined, max = 300): string | undefined {
  const flat = text?.trim();
  if (!flat) return undefined;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Turns one GitHub event into a Discord embed shaped like GitHub's own webhook posts, or
 * undefined for activity #alerts doesn't show.
 */
export function eventEmbed(repo: string, event: GitHubEvent, pull: PullRequest | undefined): APIEmbed | undefined {
  const payload = event.payload ?? {};
  const author = event.actor?.login ? { name: event.actor.login, ...(event.actor.avatar_url ? { icon_url: event.actor.avatar_url } : {}) } : undefined;
  const post = (title: string, color: number, url: string, description?: string): APIEmbed => ({
    title: `[${repo}] ${title}`.slice(0, 256),
    url,
    color,
    ...(author ? { author } : {}),
    ...(description ? { description: description.slice(0, 4000) } : {}),
  });
  if (event.type === "PushEvent") return pushEmbed(repo, payload, post);
  // GitHub reports a pull request's open and close as an issue event too; those post as pull requests.
  if (event.type === "IssuesEvent" && payload.issue?.number !== undefined && !payload.issue.pull_request) {
    const issue = payload.issue;
    const label = `#${issue.number}${issue.title ? ` ${issue.title}` : ""}`;
    const url = issue.html_url ?? `https://github.com/${repo}/issues/${issue.number}`;
    if (payload.action === "opened") return post(`Issue opened: ${label}`, COLORS.opened, url, excerpt(issue.body));
    if (payload.action === "reopened") return post(`Issue reopened: ${label}`, COLORS.opened, url);
    if (payload.action === "closed") return post(`Issue closed: ${label}`, COLORS.closed, url);
    return undefined;
  }
  const number = payload.number ?? payload.pull_request?.number ?? pull?.number;
  if (number === undefined) return undefined;
  const title = pull?.title ?? payload.pull_request?.title;
  const label = `#${number}${title ? ` ${title}` : ""}`;
  const prUrl = pull?.html_url ?? `https://github.com/${repo}/pull/${number}`;
  const embed = (heading: string, color: number, url: string, description?: string) => post(`${heading}: ${label}`, color, url, description);
  if (event.type === "PullRequestEvent") {
    if (payload.action === "opened") return embed("Pull request opened", COLORS.opened, prUrl, excerpt(pull?.body));
    if (payload.action === "reopened") return embed("Pull request reopened", COLORS.opened, prUrl);
    if (payload.action === "closed") {
      const merged = pull?.merged ?? Boolean(pull?.merged_at);
      return merged ? embed("Pull request merged", COLORS.merged, prUrl) : embed("Pull request closed", COLORS.closed, prUrl);
    }
    return undefined;
  }
  // GitHub emits "created" when a review is submitted and "updated" right after; post it once.
  if (event.type === "PullRequestReviewEvent" && payload.action === "created") {
    const state = payload.review?.state?.toLowerCase();
    const heading = state === "approved" ? "Pull request approved" : state === "changes_requested" ? "Changes requested" : "Pull request reviewed";
    return embed(heading, COLORS.review, payload.review?.html_url ?? prUrl, excerpt(payload.review?.body));
  }
  if (event.type === "PullRequestReviewCommentEvent" && payload.action === "created")
    return embed("New review comment", COLORS.comment, payload.comment?.html_url ?? prUrl, excerpt(payload.comment?.body));
  return undefined;
}

/** "[owner/repo] 2 new commits on main", listing them when GitHub's feed includes them. */
function pushEmbed(repo: string, payload: NonNullable<GitHubEvent["payload"]>, post: (title: string, color: number, url: string, description?: string) => APIEmbed): APIEmbed | undefined {
  const branch = payload.ref?.replace(/^refs\/heads\//, "");
  // Tags, and pushes that only delete a branch, aren't new commits.
  if (!branch || payload.ref?.startsWith("refs/tags/") || !payload.head || /^0+$/.test(payload.head)) return undefined;
  const commits = payload.commits ?? [];
  const compare = payload.before && !/^0+$/.test(payload.before) ? `https://github.com/${repo}/compare/${payload.before.slice(0, 12)}...${payload.head.slice(0, 12)}` : `https://github.com/${repo}/commit/${payload.head}`;
  const lines = commits.slice(-5).map((commit) => {
    const sha = commit.sha?.slice(0, 7) ?? "";
    const message = commit.message?.split("\n")[0] ?? "";
    return `[\`${sha}\`](https://github.com/${repo}/commit/${commit.sha}) ${excerpt(message, 80) ?? ""}${commit.author?.name ? ` - ${commit.author.name}` : ""}`;
  });
  const total = payload.size ?? commits.length;
  const count = total ? `${total} new commit${total === 1 ? "" : "s"}` : "New commits";
  return post(`${count} on ${branch}`, COLORS.push, compare, lines.join("\n") || undefined);
}

/**
 * Polls watched repos' public event feeds and posts new pull requests, issues and commits. GitHub's feed
 * lags by up to a few minutes and leaves out PR titles, so each PR is looked up once per poll.
 */
export class RepoWatcher {
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  /** The last error per repo, so a repo that keeps failing logs once rather than every poll. */
  private readonly failing = new Map<string, string>();

  constructor(
    private readonly store: Store,
    /** Posts to the channel the repo was connected in. */
    private readonly post: (channelId: string, embeds: APIEmbed[]) => Promise<void>,
    private readonly runGh: GhRunner = gh,
    private readonly intervalMs = 120_000,
    /** Whether the channel a repo posts to was deleted; such a repo isn't checked. */
    private readonly deleted: (channelId: string) => Promise<boolean> = async () => false,
  ) {}

  start() {
    void this.pollAll();
    this.timer = setInterval(() => void this.pollAll(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  async pollAll() {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const watched of this.store.watchedRepos()) {
        try {
          if (watched.channelId && (await this.deleted(watched.channelId)))
            throw new Error("the channel its alerts go to was deleted. Run /alerts disconnect, then connect it again with another channel");
          if (watched.channelId) await this.poll(watched.repo, watched.lastEventId, watched.channelId);
          this.failing.delete(watched.repo);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (this.failing.get(watched.repo) !== message) console.error(`Couldn't check ${watched.repo} for alerts: ${message}`);
          this.failing.set(watched.repo, message);
        }
      }
    } finally {
      this.polling = false;
    }
  }

  private async poll(repo: string, lastEventId: string | null, channelId: string) {
    const events = JSON.parse(await this.runGh(["api", `repos/${repo}/events?per_page=100`])) as GitHubEvent[];
    const newest = events[0]?.id;
    if (!newest) return;
    if (lastEventId === null) return this.store.watchRepo(repo, newest);
    const since = BigInt(lastEventId);
    const fresh = events.filter((event) => BigInt(event.id) > since).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    const pulls = new Map<number, PullRequest | undefined>();
    const embeds: APIEmbed[] = [];
    for (const event of fresh) {
      const isPull = event.type.startsWith("PullRequest");
      if (!isPull && event.type !== "IssuesEvent" && event.type !== "PushEvent") continue;
      const number = isPull ? (event.payload?.number ?? event.payload?.pull_request?.number) : undefined;
      if (number !== undefined && !pulls.has(number))
        pulls.set(number, await this.runGh(["api", `repos/${repo}/pulls/${number}`]).then((text) => JSON.parse(text) as PullRequest, () => undefined));
      const embed = eventEmbed(repo, event, number === undefined ? undefined : pulls.get(number));
      if (embed) embeds.push(embed);
    }
    const skipped = embeds.length - MAX_PER_POLL;
    const shown = skipped > 0 ? embeds.slice(-MAX_PER_POLL) : embeds;
    if (skipped > 0) shown.unshift({ description: `-# ${skipped} earlier updates on ${repo} aren't shown.` });
    // Discord takes up to 10 embeds per message.
    for (let start = 0; start < shown.length; start += 10) await this.post(channelId, shown.slice(start, start + 10));
    this.store.watchRepo(repo, newest);
  }
}
