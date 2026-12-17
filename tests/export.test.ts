import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIMessage } from "discord.js";
import { threadIdFrom, threadLog, transcript } from "../src/export.js";

test("a thread link, a message link in it, or a bare ID all name the thread", () => {
  assert.equal(threadIdFrom("https://discord.com/channels/111111111111111111/222222222222222222"), "222222222222222222");
  assert.equal(threadIdFrom("https://discord.com/channels/111111111111111111/222222222222222222/333333333333333333"), "222222222222222222");
  assert.equal(threadIdFrom(" 222222222222222222 "), "222222222222222222");
  assert.equal(threadIdFrom("my thread"), undefined);
});

test("the log for a thread is its lines from every day, oldest day first", () => {
  const dir = mkdtempSync(join(tmpdir(), "logs-"));
  writeFileSync(join(dir, "2026-01-02.jsonl"), `{"thread":"5","event":"turn end"}\n{"thread":"6","event":"turn start"}\nnot json\n`);
  writeFileSync(join(dir, "2026-01-01.jsonl"), `{"thread":"5","event":"turn start"}\n`);
  assert.deepEqual(threadLog(dir, "5"), [`{"thread":"5","event":"turn start"}`, `{"thread":"5","event":"turn end"}`]);
  assert.deepEqual(threadLog(join(dir, "missing"), "5"), []);
});

test("the transcript shows who wrote what, with cards and files", () => {
  const message = (fields: Partial<APIMessage>) => ({ embeds: [], attachments: [], content: "", ...fields }) as APIMessage;
  const text = transcript([
    message({ author: { username: "amy", global_name: "Amy" } as APIMessage["author"], timestamp: "2026-01-01T10:00:00.000000+00:00", content: "@nova-codex fix it" }),
    message({
      author: { username: "nova-agents", global_name: null, bot: true } as APIMessage["author"],
      timestamp: "2026-01-01T10:05:00.000000+00:00",
      embeds: [{ title: "Done", description: "Fixed the build", footer: { text: "Codex · 5m" } }],
      attachments: [{ filename: "screen.png" } as APIMessage["attachments"][number]],
    }),
  ]);
  assert.equal(text, "[2026-01-01 10:00:00Z] Amy: @nova-codex fix it\n[2026-01-01 10:05:00Z] nova-agents [bot]:\n  [card] Done | Fixed the build | Codex · 5m\n  [file] screen.png");
});
