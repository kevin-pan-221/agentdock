import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmbedBuilder, Message } from "discord.js";
import { progressLine, WorkingCard, type CardChannel } from "../src/discord/card.js";

test("the card names the agent, model and directory, follows steps in plain words, and ends with the outcome", async () => {
  const shown: { title?: string; description?: string; footer?: string }[] = [];
  const snapshot = (embed: EmbedBuilder) => ({ title: embed.data.title, description: embed.data.description, footer: embed.data.footer?.text });
  const posts: string[] = [];
  const channel: CardChannel = {
    send: async ({ embeds }) => {
      const id = `card${posts.length + 1}`;
      posts.push(id);
      shown.push(snapshot(embeds[0]!));
      return {
        edit: async ({ embeds: next }: { embeds: EmbedBuilder[] }) => void shown.push(snapshot(next[0]!)),
        delete: async () => void posts.splice(posts.indexOf(id), 1),
      } as unknown as Message;
    },
  };
  const card = new WorkingCard(channel, { agent: "Claude Code", model: "default model", project: "shieldy" });
  await card.start();
  assert.deepEqual(shown[0], {
    title: "Working",
    description: "**Claude Code** · default model\nin `shieldy`",
    footer: 'Follow-ups wait until this finishes · mention me with "stop" to interrupt',
  });
  card.model("claude-opus-5-5");
  card.stepped("running tests");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(shown.at(-1)?.description ?? "", /^\*\*Claude Code\*\* · claude-opus-5-5/, "the model the CLI reports replaces the guess");
  await card.end("done", "2m 4s");
  assert.deepEqual(shown.at(-1), { title: "Done", description: "**Claude Code** · claude-opus-5-5\nin `shieldy`", footer: "2m 4s · 1 step · mention me to continue" });
  assert.deepEqual(posts, ["card2"], "a new card under the reply; the working card is gone");
});

test("while working, the card's footer shows the latest step, how many, and for how long", () => {
  assert.equal(progressLine("", 0, 45_000), "Thinking · 45s");
  assert.equal(progressLine("looking something up online", 2, 130_000), "Looking something up online · 2 steps · 2m 10s");
});
