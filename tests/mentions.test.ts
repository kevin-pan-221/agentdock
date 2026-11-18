import assert from "node:assert/strict";
import { test } from "node:test";
import { leadingMentions, readableRequest } from "../src/discord/mentions.js";

const names: Record<string, string> = {
  "<@&601>": "@kpan-codex",
  "<@&602>": "@kpan-antigravity",
  "<@298637267046760450>": "@bubby",
  "<@111>": "@kpan-agents",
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
    "can you work with @kpan-antigravity to review the PRs in shieldy",
  );
});

test("people become names the agent can write back, never raw IDs", () => {
  assert.equal(
    readableRequest("<@&601> can you quiz <@298637267046760450> on virtual memory", new Set(["<@&601>"]), name),
    "can you quiz @bubby on virtual memory",
  );
  assert.equal(readableRequest("<@298637267046760450> <@&601> ask him in <#900>", new Set(["<@&601>"]), name), "@bubby @kpan-codex ask him in #general", "only addressed agents come off");
});

test("addressed agents come off the start and the end, with what joins them", () => {
  assert.equal(readableRequest("<@&601> and <@&602>: compare approaches", new Set(["<@&601>", "<@&602>"]), name), "compare approaches");
  assert.equal(readableRequest("review this <@&601>", new Set(["<@&601>"]), name), "review this");
  assert.equal(readableRequest("<@!111>, status", new Set(["<@111>"]), name), "status");
  assert.equal(readableRequest("<@111> ask <@333> to review", new Set(["<@111>"]), name), "ask <@333> to review", "an unknown mention stays as it is");
});
