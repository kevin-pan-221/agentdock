import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection } from "discord.js";
import { leadingMentions, readableRequest } from "../src/discord/mentions.js";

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

test("an agent named mid-request stays in the text by name, instead of disappearing", () => {
  assert.equal(
    readableRequest("<@&601> can you work with <@&602> to review the PRs in shieldy", new Set(["<@&601>"]), name),
    "can you work with @nova-antigravity to review the PRs in shieldy",
  );
});

test("people become names the agent can write back, never raw IDs", () => {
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
});

test("a #tasks note says who asked and links to their message; only that shape counts", async () => {
  const { readTaskNote, taskNote } = await import("../src/discord/mentions.js");
  const note = taskNote("42", "https://discord.com/channels/1/2/3", "fix the login test");
  assert.deepEqual(readTaskNote(note), { userId: "42", channelId: "2", messageId: "3" });
  assert.equal(readTaskNote("<@42> said hi"), undefined);
  assert.equal(readTaskNote("hey <@42> asked in https://discord.com/channels/1/2/3:"), undefined, "the note starts with the mention");
});

test("a message addresses an agent when it mentions a bot or an agent's @name, or replies to a bot", async () => {
  const { addressesAgent } = await import("../src/discord/mentions.js");
  const message = (users: { bot: boolean }[], roles: { name: string; tags?: { botId?: string } }[] = [], repliedUser?: { bot: boolean }) =>
    ({ mentions: { users: new Collection(users.map((user, index) => [String(index), user])), roles: new Collection(roles.map((role, index) => [String(index), role])), repliedUser } }) as never;
  assert.equal(addressesAgent(message([{ bot: true }])), true);
  assert.equal(addressesAgent(message([], [{ name: "nova-codex" }])), true);
  assert.equal(addressesAgent(message([], [], { bot: true })), true);
  assert.equal(addressesAgent(message([{ bot: false }], [{ name: "devs" }])), false, "talking to people isn't asking an agent");
});

test("the lead of several @mentioned agents is told the others wait for its brief", async () => {
  const { teamNote } = await import("../src/discord/mentions.js");
  const names: Record<string, string> = { "<@&1>": "@nova-antigravity", "<@&2>": "@robin-antigravity", "<@&3>": "@lee-codex" };
  const name = (token: string) => names[token];
  const team = ["<@&1>", "<@&2>", "<@&3>"];
  assert.equal(
    teamNote(team, new Set(["<@&1>"]), name),
    "\n\n(Also asked: @robin-antigravity, @lee-codex. You lead, and they wait for you: start your reply by mentioning each with a distinct part (what to do, why, what's known or tried, what to send back), sized to the job: for a project, a whole area each, after a short note of shared decisions. Then do your own share, kept small on a project so you stay free to lead. If the work doesn't split into independent parts, do it yourself and give them a review or check instead. You own the result: everyone's work lands on the thread's shared branch, so count a part done once its report names a commit there and a passing check, and finish with one summary for the person. Ask for the same work twice only to verify it.)",
  );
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
});
