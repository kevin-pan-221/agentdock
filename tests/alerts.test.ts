import assert from "node:assert/strict";
import { test } from "node:test";
import { AlertError, Alerts, eventEmbed, parseRepo, RepoWatcher } from "../src/alerts.js";
import { notInstant } from "../src/discord/commands.js";
import { Store } from "../src/store.js";

/** A channel where the bot may create webhooks. */
const channel = {
  id: "c1",
  webhooks: {
    channelId: "c1",
    fetch: async () => new Map(),
    create: async () => ({ id: "w1", url: "https://discord.com/api/webhooks/w1/secret" }) as never,
  },
};
/** A channel where it may not. */
const plain = { id: "c2" };

test("connect creates a GitHub hook to the channel webhook, and disconnect removes it", async () => {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const alerts = new Alerts(store, async (args) => {
    calls.push(args);
    return args.includes("POST") ? JSON.stringify({ id: 42 }) : "";
  });
  assert.equal((await alerts.connect("octo/repo", channel)).outcome, "connected");
  assert.equal((await alerts.connect("octo/repo", channel)).outcome, "already");
  assert.ok(calls[0]?.includes("config[url]=https://discord.com/api/webhooks/w1/secret/github"));
  for (const event of ["pull_request_review", "issues", "push"]) assert.ok(calls[0]?.includes(`events[]=${event}`), event);
  // Connecting again brings an older hook's events up to date.
  assert.deepEqual(calls[1]?.slice(0, 4), ["api", "--method", "PATCH", "repos/octo/repo/hooks/42"]);
  assert.ok(calls[1]?.includes("events[]=issues") && calls[1].includes("events[]=push"));
  assert.deepEqual(alerts.repos(), [{ repo: "octo/repo", channelId: "c1", how: "webhook" }]);
  assert.equal(await alerts.disconnect("octo/repo"), true);
  assert.deepEqual(calls[2], ["api", "--method", "DELETE", "repos/octo/repo/hooks/42"]);
  assert.deepEqual(alerts.repos(), []);
});

test("connect rejects a malformed repository name before calling GitHub", async () => {
  const alerts = new Alerts(new Store(":memory:"), async () => assert.fail("should not call gh"));
  await assert.rejects(alerts.connect("not a repo", channel), AlertError);
});

test("gh errors become plain instructions", async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { gh } = await import("../src/alerts.js");
  const bin = mkdtempSync(join(tmpdir(), "gh-"));
  const fake = (stderr: string) => {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${stderr}' >&2\nexit 1\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    fake('gh: Not Found (HTTP 404)\ngh: This API operation needs the "admin:repo_hook" scope.');
    await assert.rejects(gh(["api", "x"]), /gh auth refresh -h github.com -s admin:repo_hook/);
    fake("gh: Not Found (HTTP 404)");
    await assert.rejects(gh(["api", "x"]), /isn.t an admin of that repository/);
  } finally {
    process.env.PATH = path;
  }
});

test("repositories can be given as links, clone URLs or owner/name", () => {
  for (const input of [
    "octo/repo",
    "https://github.com/octo/repo",
    "https://github.com/octo/repo/",
    "github.com/octo/repo.git",
    "https://www.github.com/octo/repo/pull/12",
    "https://github.com/octo/repo/blob/main/README.md?plain=1",
    "git@github.com:octo/repo.git",
    "<https://github.com/octo/repo>",
  ])
    assert.equal(parseRepo(input), "octo/repo", input);
  for (const input of ["https://gitlab.com/octo/repo", "octo", "not a repo", "https://github.com/octo"]) assert.equal(parseRepo(input), undefined, input);
});

test("connect accepts a GitHub link", async () => {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const alerts = new Alerts(store, async (args) => (calls.push(args), JSON.stringify({ id: 7 })));
  assert.equal((await alerts.connect("https://github.com/octo/repo/pull/3", channel)).outcome, "connected");
  assert.ok(calls[0]?.includes("repos/octo/repo/hooks"));
  assert.deepEqual(alerts.repos(), [{ repo: "octo/repo", channelId: "c1", how: "webhook" }]);
});

test("without the GitHub CLI, connect says what to install", async () => {
  const alerts = new Alerts(new Store(":memory:"), async () => {
    throw new AlertError("The GitHub CLI (`gh`) isn't installed on this machine.", "no-gh");
  });
  await assert.rejects(alerts.connect("https://github.com/octo/repo", channel), /install `gh` there and run `gh auth login`/);
  assert.deepEqual(alerts.repos(), []);
});

test("without admin rights, connect watches the repo instead, starting from its newest event", async () => {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const alerts = new Alerts(store, async (args) => {
    calls.push(args);
    if (args.includes("POST")) throw new AlertError("GitHub said no: not an admin.", "refused");
    if (args[1] === "repos/octo/repo/events?per_page=1") return JSON.stringify([{ id: "500", type: "PushEvent" }]);
    return "octo/repo";
  });
  const result = await alerts.connect("https://github.com/octo/repo", channel);
  assert.equal(result.outcome, "watching");
  assert.equal(result.outcome === "watching" && result.manual?.payloadUrl, "https://discord.com/api/webhooks/w1/secret/github", "an admin could still make it instant");
  assert.deepEqual(store.watchedRepos(), [{ repo: "octo/repo", lastEventId: "500", channelId: "c1" }]);
  assert.deepEqual(alerts.repos(), [{ repo: "octo/repo", channelId: "c1", how: "watching" }]);
  assert.deepEqual((await alerts.connect("octo/repo", channel)).outcome, "already");
  assert.equal(await alerts.disconnect("octo/repo"), true);
  assert.deepEqual(store.watchedRepos(), []);
});

test("a repo that can't be found or read isn't watched", async () => {
  const store = new Store(":memory:");
  const alerts = new Alerts(store, async () => {
    throw new AlertError("GitHub said no.", "refused");
  });
  await assert.rejects(alerts.connect("octo/missing", channel), /Can't find `octo\/missing`/);
  assert.deepEqual(store.watchedRepos(), []);
});

const events = [
  { id: "103", type: "PullRequestReviewEvent", actor: { login: "amy" }, payload: { action: "created", pull_request: { number: 7 }, review: { state: "approved", body: "Looks good", html_url: "https://github.com/octo/repo/pull/7#r1" } } },
  { id: "102", type: "PullRequestReviewEvent", actor: { login: "amy" }, payload: { action: "updated", pull_request: { number: 7 }, review: { state: "approved" } } },
  { id: "101", type: "PullRequestEvent", actor: { login: "bob" }, payload: { action: "closed", number: 7, pull_request: { number: 7 } } },
  { id: "100", type: "PullRequestEvent", actor: { login: "bob" }, payload: { action: "opened", number: 7, pull_request: { number: 7 } } },
];
const pull7 = { number: 7, title: "Add search", html_url: "https://github.com/octo/repo/pull/7", merged: true, body: "Adds search." };

test("the watcher posts only events newer than its cursor, oldest first, with PR titles looked up", async () => {
  const store = new Store(":memory:");
  store.watchRepo("octo/repo", "100", "c9");
  const posted: { title?: string; url?: string; description?: string }[][] = [];
  const lookups: string[] = [];
  const channels: string[] = [];
  const watcher = new RepoWatcher(store, async (channelId, embeds) => void (channels.push(channelId), posted.push(embeds)), async (args) => {
    if (args[1]?.startsWith("repos/octo/repo/events")) return JSON.stringify(events);
    lookups.push(args[1]!);
    return JSON.stringify(pull7);
  });
  await watcher.pollAll();
  assert.deepEqual(
    posted[0]?.map((embed) => embed.title),
    ["[octo/repo] Pull request merged: #7 Add search", "[octo/repo] Pull request approved: #7 Add search"],
  );
  assert.equal(posted[0]?.[1]?.description, "Looks good");
  assert.deepEqual(lookups, ["repos/octo/repo/pulls/7"], "one lookup per PR per poll");
  assert.deepEqual(store.watchedRepos(), [{ repo: "octo/repo", lastEventId: "103", channelId: "c9" }], "the cursor moves; the channel stays");
  assert.deepEqual(channels, ["c9"]);

  await watcher.pollAll();
  assert.equal(posted.length, 1, "nothing new, nothing posted");
});

test("a repo whose channel was deleted isn't checked, and says so once in the log", async () => {
  const store = new Store(":memory:");
  store.watchRepo("octo/repo", null, "gone");
  store.watchRepo("octo/other", null, "c9");
  const checked: string[] = [];
  const logged: string[] = [];
  const original = console.error;
  console.error = (message: string) => void logged.push(message);
  try {
    const watcher = new RepoWatcher(
      store,
      async () => {},
      async (args) => (checked.push(args[1]!), JSON.stringify(events)),
      120_000,
      async (channelId) => channelId === "gone",
    );
    await watcher.pollAll();
    await watcher.pollAll();
  } finally {
    console.error = original;
  }
  assert.deepEqual(checked, ["repos/octo/other/events?per_page=100", "repos/octo/other/events?per_page=100"]);
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /octo\/repo.*channel its alerts go to was deleted.*\/alerts disconnect/);
});

test("a repo watched before it had any events starts from its first one without posting it", async () => {
  const store = new Store(":memory:");
  store.watchRepo("octo/repo", null, "c9");
  const posted: unknown[] = [];
  const watcher = new RepoWatcher(store, async (_channel, embeds) => void posted.push(embeds), async () => JSON.stringify(events));
  await watcher.pollAll();
  assert.equal(posted.length, 0);
  assert.equal(store.watchedRepos()[0]?.lastEventId, "103");
});

test("events become embeds shaped like GitHub's own posts", () => {
  assert.equal(eventEmbed("octo/repo", events[3]!, { ...pull7, merged: false })?.title, "[octo/repo] Pull request opened: #7 Add search");
  assert.equal(eventEmbed("octo/repo", events[2]!, { ...pull7, merged: false })?.title, "[octo/repo] Pull request closed: #7 Add search");
  assert.equal(eventEmbed("octo/repo", events[2]!, undefined)?.url, "https://github.com/octo/repo/pull/7", "works without the lookup");
  assert.equal(eventEmbed("octo/repo", events[1]!, undefined), undefined, "a review's follow-up \"updated\" event isn't posted again");
});

test("issues and pushes become embeds too; tags, deleted branches and a PR's issue twin don't", () => {
  const issue = (action: string, extra = {}) => ({ id: "1", type: "IssuesEvent", payload: { action, issue: { number: 5, title: "Login fails", html_url: "https://github.com/octo/repo/issues/5", body: "Steps…", ...extra } } });
  assert.equal(eventEmbed("octo/repo", issue("opened"), undefined)?.title, "[octo/repo] Issue opened: #5 Login fails");
  assert.equal(eventEmbed("octo/repo", issue("closed"), undefined)?.title, "[octo/repo] Issue closed: #5 Login fails");
  assert.equal(eventEmbed("octo/repo", issue("labeled"), undefined), undefined);
  assert.equal(eventEmbed("octo/repo", issue("opened", { pull_request: {} }), undefined), undefined, "posted as a pull request instead");

  const push = (payload: object) => eventEmbed("octo/repo", { id: "2", type: "PushEvent", payload }, undefined);
  const pushed = push({
    ref: "refs/heads/main",
    before: "aaaaaaaaaaaaaaaa",
    head: "bbbbbbbbbbbbbbbb",
    size: 2,
    commits: [
      { sha: "1111111abc", message: "Fix login\n\nlong body", author: { name: "Amy" } },
      { sha: "2222222def", message: "Add test", author: { name: "Bob" } },
    ],
  });
  assert.equal(pushed?.title, "[octo/repo] 2 new commits on main");
  assert.equal(pushed?.url, "https://github.com/octo/repo/compare/aaaaaaaaaaaa...bbbbbbbbbbbb");
  assert.equal(pushed?.description, "[`1111111`](https://github.com/octo/repo/commit/1111111abc) Fix login - Amy\n[`2222222`](https://github.com/octo/repo/commit/2222222def) Add test - Bob");
  assert.equal(push({ ref: "refs/heads/dev", head: "cccc" })?.title, "[octo/repo] New commits on dev", "GitHub's feed may leave the commits out");
  assert.equal(push({ ref: "refs/tags/v1", head: "cccc" }), undefined);
  assert.equal(push({ ref: "refs/heads/old", head: "0000000000" }), undefined, "a deleted branch");
});

test("in a channel where the bot can't make webhooks, it watches without asking GitHub for one", async () => {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const alerts = new Alerts(store, async (args) => {
    calls.push(args);
    return args[1]?.endsWith("events?per_page=1") ? JSON.stringify([]) : "octo/repo";
  });
  const result = await alerts.connect("octo/repo", plain);
  assert.equal(result.outcome, "watching");
  assert.equal(result.outcome === "watching" && result.manual, undefined);
  assert.equal(calls.some((args) => args.includes("POST")), false);
  assert.deepEqual(store.watchedRepos(), [{ repo: "octo/repo", lastEventId: null, channelId: "c2" }]);
});

/** A thread in #c1: alerts go to the thread through #c1's webhook. */
function threadIn(created: string[]) {
  return {
    id: "t1",
    threadId: "t1",
    webhooks: {
      channelId: "c1",
      fetch: async () => new Map(created.map((id) => [id, { id, token: "secret", url: `https://discord.com/api/webhooks/${id}/secret` }])) as never,
      create: async () => (created.push("w1"), { id: "w1", token: "secret", url: "https://discord.com/api/webhooks/w1/secret" }) as never,
    },
  };
}

test("connecting in a thread posts there through the parent channel's webhook", async () => {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const alerts = new Alerts(store, async (args) => (calls.push(args), args.includes("POST") ? JSON.stringify({ id: calls.length }) : ""));
  const created: string[] = [];
  const result = await alerts.connect("octo/repo", threadIn(created));
  assert.deepEqual(result, { outcome: "connected", repo: "octo/repo", inThread: true });
  assert.ok(calls[0]?.includes("config[url]=https://discord.com/api/webhooks/w1/secret/github?thread_id=t1"), "Discord's thread_id delivers into the thread");
  assert.deepEqual(alerts.repos(), [{ repo: "octo/repo", channelId: "t1", how: "webhook" }]);
  await alerts.connect("octo/other", threadIn(created));
  assert.deepEqual(created, ["w1"], "the parent channel's webhook is made once and reused");
});

test("a repo watched in a thread upgrades to instant once webhooks are possible, without posting twice", async () => {
  const store = new Store(":memory:");
  const alerts = new Alerts(store, async (args) =>
    args.includes("POST") ? JSON.stringify({ id: 9 }) : args[1]?.endsWith("events?per_page=1") ? "[]" : "octo/repo",
  );
  const noPermission = { id: "t1", noWebhooks: "I don't have Discord's **Manage Webhooks** permission in #general." };
  const first = await alerts.connect("octo/repo", noPermission);
  assert.equal(first.outcome === "watching" && first.blocker.side, "discord");
  const again = await alerts.connect("octo/repo", noPermission);
  assert.deepEqual(again, { outcome: "already", repo: "octo/repo", how: "watching", blocker: { side: "discord", reason: noPermission.noWebhooks } }, "connecting again says why it's still not instant");
  assert.equal((await alerts.connect("octo/repo", threadIn([]))).outcome, "connected");
  assert.deepEqual(store.watchedRepos(), [], "the watcher stops, so nothing is posted twice");
  assert.deepEqual(alerts.repos(), [{ repo: "octo/repo", channelId: "t1", how: "webhook" }]);
});

test("not-instant explanations say which side is missing something, and how to retry", async () => {
  const alerts = new Alerts(new Store(":memory:"), async (args) => {
    if (args.includes("POST")) throw new AlertError("GitHub said no: the GitHub login on AgentDock's machine isn't an admin of that repository.", "refused");
    return args[1]?.endsWith("events?per_page=1") ? "[]" : "octo/repo";
  });
  const result = await alerts.connect("octo/repo", channel);
  assert.equal(result.outcome === "watching" && result.blocker.side, "github");
  const github = notInstant(result.outcome === "watching" ? result.blocker : { side: "github", reason: "" });
  assert.match(github, /^On GitHub's side: the GitHub login on AgentDock's machine isn't an admin/);
  assert.match(github, /run `\/alerts connect` again with the same channel to switch to instant alerts; nothing is posted twice/);
  assert.match(notInstant({ side: "discord", reason: "I don't have Discord's **Manage Webhooks** permission in #general." }), /^On Discord's side: I don't have Discord's \*\*Manage Webhooks\*\*/);
});
