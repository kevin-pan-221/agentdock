import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection } from "discord.js";
import { filesOnly, leadingMentions, readableRequest } from "../src/discord/mentions.js";
import { takeDirectory } from "../src/directories.js";
import { parseAgentChoice, parseIntent } from "../src/intents.js";

const names: Record<string, string> = {
  "<@&601>": "@nova-codex",
  "<@&602>": "@nova-antigravity",
  "<@314159265358979323>": "@robin",
  "<@111>": "@nova-agents",
  "<#900>": "#general",
};
const name = (token: string) => names[token];

test("the mentions before the first word are who a message is for", () => {
  assert.deepEqual(leadingMentions("<@&601> can you work with <@&602> to review the PRs"), ["<@&601>"]);
  assert.deepEqual(leadingMentions("<@&601> <@&602> review this"), ["<@&601>", "<@&602>"]);
  assert.deepEqual(leadingMentions("<@&601>, and <@!111>: go"), ["<@&601>", "<@111>"]);
  assert.deepEqual(leadingMentions("and <@&601> too"), [], "a message starting with a word opens with no one");
  assert.deepEqual(leadingMentions("review this <@&601>"), []);
});

test("agents and people named mid-request stay as names the agent can write back, never raw IDs", () => {
  assert.equal(
    readableRequest("<@&601> can you work with <@&602> to review the PRs in shieldy", new Set(["<@&601>"]), name),
    "can you work with @nova-antigravity to review the PRs in shieldy",
  );
  assert.equal(
    readableRequest("<@&601> can you quiz <@314159265358979323> on virtual memory", new Set(["<@&601>"]), name),
    "can you quiz @robin on virtual memory",
  );
  assert.equal(readableRequest("<@314159265358979323> <@&601> ask him in <#900>", new Set(["<@&601>"]), name), "@robin @nova-codex ask him in #general", "only addressed agents come off");
});

test("addressed agents come off the start and the end, with what joins them", () => {
  assert.equal(readableRequest("<@&601> and <@&602>: compare approaches", new Set(["<@&601>", "<@&602>"]), name), "compare approaches");
  assert.equal(readableRequest("review this <@&601>", new Set(["<@&601>"]), name), "review this");
  assert.equal(readableRequest("<@!111>, status", new Set(["<@111>"]), name), "status");
  assert.equal(readableRequest("<@111> ask <@333> to review", new Set(["<@111>"]), name), "ask <@333> to review", "an unknown mention stays as it is");
  assert.equal(readableRequest("and the docs too", new Set(["<@111>"]), name), "and the docs too", "nobody to join it to");
});

test("a #tasks note says who asked and links to their message; only that shape counts", async () => {
  const { readTaskNote, taskNote } = await import("../src/discord/mentions.js");
  const note = taskNote("42", "https://discord.com/channels/1/2/3", "fix the login test");
  assert.deepEqual(readTaskNote(note), { userId: "42", channelId: "2", messageId: "3" });
  assert.equal(taskNote("42", "https://discord.com/channels/1/2/3", "x".repeat(3000)).length, 2000, "Discord's limit");
  assert.equal(readTaskNote("<@42> said hi"), undefined);
  assert.equal(readTaskNote("hey <@42> asked in https://discord.com/channels/1/2/3:"), undefined, "the note starts with the mention");
});

test("a message addresses an agent when it mentions a bot or an agent's @name, or replies to a bot", async () => {
  const { addressesAgent } = await import("../src/discord/mentions.js");
  const message = (users: { bot: boolean }[], roles: { name: string; tags?: { botId?: string } }[] = [], repliedUser?: { bot: boolean }) =>
    ({ mentions: { users: new Collection(users.map((user, index) => [String(index), user])), roles: new Collection(roles.map((role, index) => [String(index), role])), repliedUser } }) as never;
  assert.equal(addressesAgent(message([{ bot: false }, { bot: true }])), true);
  assert.equal(addressesAgent(message([], [{ name: "devs" }, { name: "nova-codex" }])), true);
  assert.equal(addressesAgent(message([], [], { bot: true })), true);
  assert.equal(addressesAgent(message([{ bot: false }], [{ name: "devs" }])), false, "talking to people isn't asking an agent");
});

test("the lead of several @mentioned agents is told the others wait for its brief", async () => {
  const { teamNote } = await import("../src/discord/mentions.js");
  const names: Record<string, string> = { "<@&1>": "@nova-antigravity", "<@&2>": "@robin-antigravity", "<@&3>": "@lee-codex" };
  const name = (token: string) => names[token];
  const team = ["<@&1>", "<@&2>", "<@&3>"];
  assert.match(teamNote(team, new Set(["<@&1>"]), name), /Also asked: @robin-antigravity, @lee-codex\. You lead, and they wait for you/);
  assert.match(teamNote(team.slice(0, 2), new Set(["<@&1>"]), name), /Also asked: @robin-antigravity\. You two work as equals, with no supervisor\./, "two agents have no lead");
  assert.equal(teamNote(team, new Set(["<@&2>"]), name), "", "a helper starts from the lead's brief instead");
  assert.equal(teamNote(["<@&1>"], new Set(["<@&1>"]), name), "", "alone, nothing to add");
});

test("a thread's title is its request's first line, without the mentions it opens with", async () => {
  const { threadTitle } = await import("../src/discord/mentions.js");
  assert.equal(threadTitle("<@&1> <@&2> can you test the integration?\nmore", "New task"), "can you test the integration?");
  assert.equal(threadTitle("@nova-codex @robin-agents, @lee-agents: fix the build", "New task"), "fix the build");
  assert.equal(threadTitle("review this with @amy", "New task"), "review this with @amy", "a name later on stays");
  assert.equal(threadTitle("<@&1>", "New task"), "New task");
  assert.equal(threadTitle("x".repeat(90), "New task"), "x".repeat(90));
  assert.ok(threadTitle("x".repeat(200), "New task").length <= 100, "Discord's limit");
});

test("a message that's only files becomes a request, whatever they're called", () => {
  const files = (...names: string[]) => ({ attachments: new Map(names.map((name) => [name, { name }])) }) as never;
  assert.equal(filesOnly(files()), "");
  assert.equal(filesOnly(files("a.txt", "b.png")), "See a.txt, b.png, attached: that's my whole message.");
  for (const name of ["status.txt", "stop.md", "settings.json", "undo.png", "codex.md", "in web.txt"]) {
    const text = filesOnly(files(name));
    assert.deepEqual([parseIntent(text), parseAgentChoice(text), takeDirectory(text).directory], [undefined, undefined, undefined], name);
  }
});
