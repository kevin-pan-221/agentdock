import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatReply, paragraphEnd, splitMessage, takeAttachments } from "../src/discord/render.js";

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

function recorder() {
  const sent: string[] = [];
  let edits = 0;
  const sink = {
    send: async (content: string) => {
      sent.push(content);
      return { edit: async () => void edits++ };
    },
  };
  return { sent, sink, edits: () => edits };
}

test("finished paragraphs are posted as new messages; nothing is edited", async () => {
  const { sent, sink, edits } = recorder();
  const reply = new ChatReply(sink, 60_000);
  reply.append("Looking at the repo.\n\nFound two issues");
  await reply.flush();
  assert.deepEqual(sent, ["Looking at the repo.", "Found two issues"], "flush posts everything");
  reply.append(":\n\n1. keys\n2. CORS");
  await reply.finish("in api · 4s");
  assert.deepEqual(sent.slice(2), [":\n\n1. keys\n2. CORS\n-# in api · 4s"]);
  assert.equal(edits(), 0);
  assert.equal(reply.text, "Looking at the repo.\n\nFound two issues:\n\n1. keys\n2. CORS");
});

test("the first finished paragraph goes out at once; later ones wait for a pause", async () => {
  const { sent, sink } = recorder();
  const reply = new ChatReply(sink, 60_000);
  reply.append("Sure, looking now.\n\nThe config");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, ["Sure, looking now."]);
  reply.append(" file has keys.\n\nAlso CORS");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 1, "the second paragraph waits for a pause");
  await reply.finish();
  assert.deepEqual(sent, ["Sure, looking now.", "The config file has keys.\n\nAlso CORS"]);
});

test("a pause posts whole paragraphs and keeps the unfinished one", async () => {
  const { sent, sink } = recorder();
  const reply = new ChatReply(sink, 5);
  reply.append("First paragraph.\n\nSecond is still being wri");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(sent, ["First paragraph."], "the unfinished paragraph stays back");
  reply.append("tten.");
  await reply.finish();
  assert.deepEqual(sent, ["First paragraph.", "Second is still being written."]);
});

test("code blocks are never cut at a blank line inside them", () => {
  const text = "Here:\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter";
  assert.equal(paragraphEnd(text), text.indexOf("After"));
  assert.equal(paragraphEnd("```\na\n\nb"), 0, "an open code block holds everything back");
});

test("notes stand on their own line and the shaping runs on what's posted", async () => {
  const { sent, sink } = recorder();
  const reply = new ChatReply(sink, 60_000, (text) => text.toUpperCase());
  reply.note("In web, where rob worked last.");
  reply.append("on it");
  await reply.finish();
  assert.deepEqual(sent, ["-# IN WEB, WHERE ROB WORKED LAST.", "ON IT"]);
});

test("an [attach: …] line becomes a file on that paragraph's message; in code it's just text", async () => {
  assert.deepEqual(takeAttachments("Here's the chart:\n[attach: out/chart.png]\n\nDone."), { text: "Here's the chart:\n\nDone.", files: ["out/chart.png"] });
  assert.deepEqual(takeAttachments("```\n[attach: x.png]\n```").files, []);
  assert.equal(takeAttachments("a\n\n\n\nb").text, "a\n\n\n\nb", "text without a marker is left as it was");

  const posts: { content: string; files?: string[] }[] = [];
  const reply = new ChatReply({ send: async (content, files) => (posts.push({ content, ...(files ? { files } : {}) }), { edit: async () => {} }) }, 60_000, (text) => text.toUpperCase());
  reply.append("The report:\n[attach: /abs/project/report.pdf]\n\n[attach: a.png]\n[attach: `b.png`]");
  await reply.finish();
  assert.deepEqual(posts, [
    { content: "THE REPORT:", files: ["/abs/project/report.pdf"] },
    { content: "", files: ["a.png", "b.png"] },
  ], "paths are taken before shaping; files alone still post");
});

test("steps in a row share one grey message under the text before them, and writing starts a new run", async () => {
  const sent: string[] = [];
  const edited: string[] = [];
  const sink = {
    send: async (content: string) => {
      sent.push(content);
      return { edit: async (content: string) => void edited.push(content) };
    },
  };
  const reply = new ChatReply(sink, 60_000);
  reply.append("Checking the tests.\n\n");
  reply.step("Running `npm test`");
  reply.step("Read `src/a.ts`");
  await reply.flush();
  assert.deepEqual(sent, ["Checking the tests.", "-# Running `npm test`\n-# Read `src/a.ts`"]);
  reply.step("Running `npm run lint`");
  reply.append("All green.");
  reply.step("Running `git status`");
  await reply.finish();
  assert.deepEqual(sent.slice(2), ["-# Running `npm run lint`", "All green.", "-# Running `git status`"], "a prompt or text ends a run");
  assert.deepEqual(edited, []);
});

test("a run that is already posted grows by edits and keeps its latest steps", async () => {
  const sent: string[] = [];
  const edited: string[] = [];
  const sink = {
    send: async (content: string) => {
      sent.push(content);
      return { edit: async (content: string) => void edited.push(content) };
    },
  };
  const reply = new ChatReply(sink, 60_000);
  reply.step("step 1");
  await new Promise((resolve) => setImmediate(resolve));
  for (let index = 2; index <= 10; index++) reply.step(`step ${index}`);
  await reply.finish();
  assert.deepEqual(sent, ["-# step 1"]);
  assert.equal(edited.at(-1), ["2 earlier steps", ...Array.from({ length: 8 }, (_, index) => `step ${index + 3}`)].map((line) => `-# ${line}`).join("\n"));
});
