import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection, type Message } from "discord.js";
import { drivingPerson } from "../src/discord/driving.js";

const BOT = "900";

/** Who a bot's message works for, after `before` was said; people are "amy" and "bob". */
async function driver({ before = [], goal, starter, says = "over to you", linked }: { before?: Message[]; goal?: Message; starter?: Message; says?: string; linked?: Message }) {
  const guild = { members: { fetch: async (id: string) => ({ id }) } };
  const channel = {
    isThread: () => true,
    messages: { fetch: async () => new Collection(before.map((message) => [message.id, message])) },
    fetchStarterMessage: async () => starter ?? null,
  };
  const channels = { fetch: async () => (linked ? { messages: { fetch: async () => linked } } : null) };
  const person = await drivingPerson({ id: "999", content: says, author: { id: "901", bot: true }, guild, channel } as unknown as Message, channels as never, goal, () => undefined);
  return person && `${person.id}: ${person.startedWith}`;
}
let next = 1;
const said = (by: string, content: string, toAgent = false) =>
  ({
    id: String(next++),
    createdTimestamp: next,
    content,
    author: { id: by, username: by, displayName: by, bot: by === BOT },
    member: null,
    mentions: { users: new Collection(toAgent ? [[BOT, { bot: true }]] : []), roles: new Collection(), repliedUser: null },
  }) as unknown as Message;

test("agents work for the last person who asked an agent here, not whoever is chatting", async () => {
  const before = [said("amy", "fix it", true), said("bob", "nice weather")];
  assert.equal(await driver({ before }), "amy: fix it");
  assert.equal(await driver({ before: [...before, said("bob", "and the docs", true)] }), "bob: and the docs");
  assert.equal(await driver({ before: [said("bob", "nice weather"), said(BOT, "hello", true)] }), undefined, "nobody asked, and a bot can't");
});

test("a swarm's goal counts as asking, though it tags no agent, until someone asks for something else", async () => {
  const web = said("amy", "web", true);
  const goal = said("amy", "build it");
  assert.equal(await driver({ before: [said("bob", "hm"), goal, said("bob", "cool")], goal }), "amy: build it");
  assert.equal(await driver({ before: [web, goal], goal }), "amy: build it", "over what they told the bot before");
  assert.equal(await driver({ before: [said("bob", "cool")], goal }), "amy: build it", "said too long ago to be among the latest");
  assert.equal(await driver({ before: [goal, said("bob", "also this", true)], goal }), "bob: also this");
});

test("a bot's label picks between people who asked, and can't name anyone else", async () => {
  const before = [said("amy", "fix it", true), said("bob", "and the docs", true), said("eve", "hi")];
  assert.equal(await driver({ before, says: "-# Codex · for amy\nyour part" }), "amy: fix it");
  assert.equal(await driver({ before, says: "-# Codex · for eve\nyour part" }), "bob: and the docs");
});

test("a thread opened from a #tasks note works for whoever the note says, once their message confirms it", async () => {
  const starter = said(BOT, "<@300> asked in https://discord.com/channels/1/2/3:\nfix it");
  assert.equal(await driver({ starter, linked: said("300", "fix it") }), "300: fix it");
  assert.equal(await driver({ starter, linked: said("400", "fix it") }), undefined, "someone else's message");
  assert.equal(await driver({ starter }), undefined);
  assert.equal(await driver({ starter: said("amy", "fix it") }), "amy: fix it", "a thread on their own message");
});
