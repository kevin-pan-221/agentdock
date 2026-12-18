import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmbedBuilder, Message } from "discord.js";
import type { Question } from "../src/agents/types.js";
import { Prompts, readAnswer, readApproval, type PromptChannel } from "../src/discord/prompts.js";

test("approvals read yes, no and always in everyday words", () => {
  for (const yes of ["yes", "Yes!", "y", "ok", "sure", "go ahead", "lgtm", "👍"]) assert.equal(readApproval(yes), "allow", yes);
  for (const always of ["always", "yes always", "Yes, always", "for this task"]) assert.equal(readApproval(always), "allow_for_task", always);
  for (const no of ["no", "nope", "deny", "don't", "stop", "👎"]) assert.equal(readApproval(no), "deny", no);
  for (const unclear of ["maybe", "what does it do?", ""]) assert.equal(readApproval(unclear), undefined, unclear);
});

const pick: Question = {
  id: "q",
  header: "Feedback",
  question: "Which source?",
  options: [
    { label: "Camera", description: "" },
    { label: "Lidar", description: "" },
    { label: "GPS", description: "" },
  ],
  multiSelect: false,
};

test("questions take a number, an option's name, or your own words", () => {
  assert.deepEqual(readAnswer(pick, "2"), ["Lidar"]);
  assert.deepEqual(readAnswer(pick, " gps "), ["GPS"]);
  assert.deepEqual(readAnswer(pick, "use the barometer instead"), ["use the barometer instead"]);
  assert.deepEqual(readAnswer(pick, "1, 3"), ["1, 3"], "several numbers only count when several answers are allowed");
  assert.deepEqual(readAnswer({ ...pick, multiSelect: true }, "1, 3"), ["Camera", "GPS"]);
  assert.deepEqual(readAnswer({ ...pick, multiSelect: true }, "1 and 2"), ["Camera", "Lidar"]);
  assert.deepEqual(readAnswer(pick, "7"), ["7"]);
  assert.deepEqual(readAnswer({ ...pick, multiSelect: true }, "1, 7"), ["1, 7"], "no such option 7");
  assert.deepEqual(readAnswer({ ...pick, multiSelect: true }, "1 but not at night"), ["1 but not at night"]);
});

function fakeThread() {
  const cards: { content: string; embeds: EmbedBuilder[]; id: string; edits: EmbedBuilder[][] }[] = [];
  const channel: PromptChannel = {
    id: "thread1",
    send: async (options) => {
      const card = { ...options, id: `card${cards.length}`, edits: [] as EmbedBuilder[][] };
      cards.push(card);
      return { id: card.id, edit: async ({ embeds }: { embeds: EmbedBuilder[] }) => void card.edits.push(embeds) } as unknown as Message;
    },
  };
  const replies: string[] = [];
  const say = (userId: string, content: string, replyTo?: string) =>
    ({
      channelId: "thread1",
      author: { id: userId, username: userId },
      member: { displayName: userId },
      content,
      reference: replyTo ? { messageId: replyTo } : null,
      reply: async ({ content: text }: { content: string }) => void replies.push(text),
      react: async () => {},
    }) as unknown as Message;
  return { channel, cards, replies, say };
}

test("a card is answered by its audience replying in the thread", async () => {
  const prompts = new Prompts();
  const t = fakeThread();
  const decision = prompts.approval(t.channel, { agentName: "rob", userIds: ["sam"] }, { title: "Run a command", detail: "npm test" }, new AbortController().signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(t.cards[0]?.content, "<@sam>");

  assert.equal(await prompts.answer(t.say("amy", "yes")), false, "not for Amy");
  assert.equal(await prompts.answer(t.say("sam", "hmm")), true);
  assert.match(t.replies[0] ?? "", /yes.*no.*always/);
  assert.equal(await prompts.answer(t.say("sam", "always")), true);
  assert.equal(await decision, "allow_for_task");
  assert.match(t.cards[0]!.edits[0]![0]!.data.footer?.text ?? "", /Approved for the rest of this task — sam/);
  assert.equal(await prompts.answer(t.say("sam", "yes")), false, "nothing left waiting");
});

test("with two cards waiting, a Discord reply picks one; otherwise the newest", async () => {
  const prompts = new Prompts();
  const t = fakeThread();
  const signal = new AbortController().signal;
  const first = prompts.questions(t.channel, { agentName: "rob", userIds: ["sam"] }, [pick], signal);
  const second = prompts.approval(t.channel, { agentName: "duckie", userIds: ["sam"] }, { title: "Change files", detail: "a.ts" }, signal);
  await new Promise((resolve) => setImmediate(resolve));
  await prompts.answer(t.say("sam", "no"));
  assert.equal(await second, "deny");
  assert.match(t.cards[1]!.edits[0]![0]!.data.footer?.text ?? "", /^Denied — sam/);
  await prompts.answer(t.say("sam", "3", "card0"));
  assert.deepEqual(await first, { q: ["GPS"] });
});

test("a Discord reply to a card answers it, though Discord counts that reply as mentioning the bot", async () => {
  const prompts = new Prompts();
  const t = fakeThread();
  const decision = prompts.approval(t.channel, { agentName: "Antigravity", userIds: ["robin"] }, { title: "Run a command", detail: "ls -la shieldy" }, new AbortController().signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await prompts.answer(t.say("robin", "also check the tests", "agent-reply"), true), false, "a reply to the agent's message is a request");
  assert.equal(await prompts.answer(t.say("robin", "yes", "card0"), true), true);
  assert.equal(await decision, "allow");
});

test("stopping the task cancels its waiting card", async () => {
  const prompts = new Prompts();
  const t = fakeThread();
  const abort = new AbortController();
  const decision = prompts.approval(t.channel, { agentName: "rob", userIds: ["sam"] }, { title: "Run a command", detail: "rm -rf build" }, abort.signal);
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort();
  assert.equal(await decision, "deny");
  assert.match(t.cards[0]!.edits[0]![0]!.data.footer?.text ?? "", /Cancelled/);
  assert.equal(await prompts.answer(t.say("sam", "yes")), false);
});
