import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveReply, splitMessage } from "../src/discord/render.js";

test("short text stays in one message", () => {
  assert.deepEqual(splitMessage("hello\nworld"), ["hello\nworld"]);
});

test("long text splits on lines within the limit", () => {
  const text = Array.from({ length: 50 }, (_, index) => `line ${index} ${"x".repeat(30)}`).join("\n");
  const chunks = splitMessage(text, 200);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 200, `chunk of ${chunk.length}`);
  assert.equal(chunks.join("\n"), text);
});

test("a code block cut by a split is closed and reopened with its language", () => {
  const text = ["```ts", ...Array.from({ length: 30 }, (_, index) => `const a${index} = ${index};`), "```"].join("\n");
  const chunks = splitMessage(text, 200);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.equal((chunk.match(/```/g) ?? []).length % 2, 0, chunk);
  assert.ok(chunks[1]?.startsWith("```ts\n"));
});

test("a line longer than a message is hard-split", () => {
  const chunks = splitMessage("y".repeat(500), 100);
  assert.ok(chunks.length >= 5);
  for (const chunk of chunks) assert.ok(chunk.length <= 100);
});

test("LiveReply edits one message, then starts another when it fills", async () => {
  const sent: { content: string }[] = [];
  const sink = {
    send: async (content: string) => {
      const message = { content, edit: async (next: string) => void (message.content = next) };
      sent.push(message);
      return message;
    },
  };
  const reply = new LiveReply(sink, 10_000);
  reply.append("Hello");
  await reply.flush();
  reply.append(" there");
  reply.note("Running `ls`");
  await reply.flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.content, "Hello there\n-# Running `ls`\n");
  reply.append(`${"z".repeat(1000)}\n${"z".repeat(1000)}`);
  await reply.finish("done");
  assert.equal(sent.length, 2);
  assert.ok(sent[1]?.content.endsWith("-# done\n"));
});

test("the status line is replaced as work goes on and gone when the reply finishes", async () => {
  const sent: { content: string }[] = [];
  const sink = {
    send: async (content: string) => {
      const message = { content, edit: async (next: string) => void (message.content = next) };
      sent.push(message);
      return message;
    },
  };
  const reply = new LiveReply(sink, 10_000);
  reply.status("Working…");
  await reply.flush();
  assert.equal(sent[0]?.content, "-# Working…", "a message appears before any text");
  reply.append("Looking at the repo.");
  reply.status("Working… git status · 1 step");
  reply.status("Working… git log · 2 steps");
  await reply.flush();
  assert.equal(sent[0]?.content, "Looking at the repo.\n-# Working… git log · 2 steps");
  await reply.finish("in api · 4s");
  assert.equal(sent[0]?.content, "Looking at the repo.\n-# in api · 4s\n");
  assert.equal(sent.length, 1);
});
