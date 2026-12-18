import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmbedBuilder, Message } from "discord.js";
import { changedLine, progressLine, WorkingCard, type CardChannel } from "../src/discord/card.js";

test("the card names the agent, model and directory, follows steps in plain words, and ends with the outcome", async () => {
  const shown: { title?: string; description?: string; footer?: string }[] = [];
  const snapshot = (embed: EmbedBuilder) => ({ title: embed.data.title, description: embed.data.description, footer: embed.data.footer?.text });
  const posts: string[] = [];
  const buttons: string[][] = [];
  const channel: CardChannel = {
    send: async ({ embeds, components = [] }) => {
      buttons.push(components.flatMap((row) => row.components.map((button) => (button.toJSON() as { custom_id: string }).custom_id)));
      const id = `card${posts.length + 1}`;
      posts.push(id);
      shown.push(snapshot(embeds[0]!));
      return {
        edit: async ({ embeds: next }: { embeds: EmbedBuilder[] }) => void shown.push(snapshot(next[0]!)),
        delete: async () => void posts.splice(posts.indexOf(id), 1),
      } as unknown as Message;
    },
  };
  const card = new WorkingCard(channel, { agent: "Claude Code", model: "default model", project: "shieldy", turnId: "claude:1" });
  await card.start();
  assert.deepEqual(shown[0], {
    title: "Working",
    description: "**Claude Code** · default model\nin `shieldy`",
    footer: "Follow-ups wait until this finishes",
  });
  card.model("claude-opus-5-5");
  card.stepped("running tests");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(shown.at(-1)?.description ?? "", /^\*\*Claude Code\*\* · claude-opus-5-5/, "the model the CLI reports replaces the guess");
  await card.end("done", "2m 4s", { changes: { files: 3, added: 40, removed: 12, branch: "fix/login", state: "not pushed" } });
  assert.deepEqual(shown.at(-1), { title: "Done", description: "**Claude Code** · claude-opus-5-5\nin `shieldy`\nChanged 3 files, +40 −12 · `fix/login`, not pushed", footer: "2m 4s · 1 step · mention me to continue" });
  assert.deepEqual(buttons, [["stop:claude:1"], []], "Stop only while there's something to stop");
  assert.deepEqual(posts, ["card2"], "a new card under the reply; the working card is gone");
});

test("while working, the card's footer shows the latest step, how many, and for how long", () => {
  assert.equal(progressLine("", 0, 45_000), "Thinking · 45s");
  assert.equal(progressLine("looking something up online", 2, 130_000), "Looking something up online · 2 steps · 2m 10s");
});

test("a browser screenshot shows on the card at most every 10 seconds, and stays with the outcome", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const uploads: { image?: string; files: string[]; data: string[] }[] = [];
  const record = (embed: EmbedBuilder, files: { name: string; attachment: Buffer }[] = []) =>
    void uploads.push({ image: embed.data.image?.url, files: files.map((file) => file.name), data: files.map((file) => file.attachment.toString()) });
  const channel: CardChannel = {
    send: async ({ embeds, files }) => {
      record(embeds[0]!, files);
      return { edit: async ({ embeds: next, files: sent }: { embeds: EmbedBuilder[]; files?: { name: string; attachment: Buffer }[] }) => record(next[0]!, sent), delete: async () => {} } as unknown as Message;
    },
  };
  const card = new WorkingCard(channel, { agent: "Codex", model: "gpt-6", project: "web", turnId: "codex:1" });
  await card.start();
  const shot = (text: string, mediaType = "image/png") => card.screenshot({ data: Buffer.from(text), mediaType });
  shot("first");
  t.mock.timers.tick(3_000);
  assert.deepEqual(uploads.at(-1), { image: "attachment://screen.png", files: ["screen.png"], data: ["first"] });
  shot("second");
  shot("third");
  t.mock.timers.tick(3_000);
  assert.equal(uploads.length, 2, "not yet: the last upload was 3s ago");
  t.mock.timers.tick(7_000);
  assert.deepEqual(uploads.at(-1)?.data, ["third"], "only the latest goes up");
  shot("not a picture we post", "image/svg+xml");
  await card.end("done", "1m");
  assert.deepEqual(uploads.at(-1), { image: "attachment://screen.png", files: ["screen.png"], data: ["third"] });
});

test("what changed reads plainly, and links only to work that's on GitHub", () => {
  assert.equal(changedLine({ files: 1, added: 2, removed: 0, branch: "main", state: "pushed", url: "https://github.com/o/r/tree/main" }), "Changed 1 file, +2 −0 · [`main`](https://github.com/o/r/tree/main)");
  assert.equal(changedLine({ files: 2, added: 0, removed: 5, branch: "main", state: "pushed" }), "Changed 2 files, +0 −5 · `main`");
  assert.equal(changedLine({ files: 1, added: 0, removed: 0, state: "not committed" }), "Changed 1 file · not committed", "a picture has no lines, a detached checkout no branch");
});
