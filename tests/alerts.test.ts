import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextChannel } from "discord.js";
import { AlertError, Alerts, parseRepo } from "../src/alerts.js";
import { Store } from "../src/store.js";

const channel = {
  fetchWebhooks: async () => new Map(),
  createWebhook: async () => ({ id: "w1", url: "https://discord.com/api/webhooks/w1/secret" }),
} as unknown as TextChannel;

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
  assert.ok(calls[0]?.includes("events[]=pull_request_review"));
  assert.deepEqual(alerts.repos(), ["octo/repo"]);
  assert.equal(await alerts.disconnect("octo/repo"), true);
  assert.deepEqual(calls[1], ["api", "--method", "DELETE", "repos/octo/repo/hooks/42"]);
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
    await assert.rejects(gh(["api", "x"]), /admin of it/);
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
  assert.deepEqual(alerts.repos(), ["octo/repo"]);
});

test("when gh can't add the hook, connect hands back the manual steps instead", async () => {
  const store = new Store(":memory:");
  const alerts = new Alerts(store, async () => {
    throw new AlertError("GitHub said no: not an admin.");
  });
  const result = await alerts.connect("https://github.com/octo/repo", channel);
  assert.deepEqual(result, {
    outcome: "manual",
    repo: "octo/repo",
    reason: "GitHub said no: not an admin.",
    payloadUrl: "https://discord.com/api/webhooks/w1/secret/github",
    settingsUrl: "https://github.com/octo/repo/settings/hooks/new",
  });
  assert.deepEqual(alerts.repos(), [], "nothing is recorded for a hook AgentDock didn't add");
});
