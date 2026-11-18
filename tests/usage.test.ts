import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUsage } from "../src/discord/panel.js";
import { UsageStatus, usageStatus } from "../src/discord/usageStatus.js";
import type { PresenceData } from "discord.js";
import type { Usage } from "../src/agents/types.js";

test("usage shows a bar, a percentage and a relative reset time per window", () => {
  const text = formatUsage("bub", {
    plan: "max",
    windows: [
      { label: "5-hour", usedPercent: 42, resetsAt: 1_900_000_000_000 },
      { label: "Weekly", usedPercent: 130 },
    ],
  });
  assert.equal(text, "**bub** · max plan\n5-hour `▓▓▓▓░░░░░░` 42% · resets <t:1900000000:R>\nWeekly `▓▓▓▓▓▓▓▓▓▓` 100%");
  assert.equal(formatUsage("bub", undefined), "**bub** · its CLI doesn't report usage");
});

test("bot status shows overall usage windows without substituting model-specific weekly limits", () => {
  assert.equal(usageStatus("codex", { windows: [
    { label: "Weekly (Opus)", usedPercent: 99 },
    { label: "Weekly", usedPercent: 18.4 },
    { label: "5-hour", usedPercent: 42.6 },
  ] }), "Codex 5h 43% · week 18%");
  assert.equal(usageStatus("antigravity", undefined), "Antigravity 5h n/a · week n/a");
  assert.equal(usageStatus("claude", { windows: [
    { label: "5-hour", usedPercent: 130 }, { label: "Weekly", usedPercent: NaN },
  ] }), "Claude 5h 100% · week n/a");
});

test("a slow agent doesn't block status updates, and stopping prevents late presence writes", async () => {
  let finish!: (usage: Usage | undefined) => void;
  const slow = new Promise<Usage | undefined>((resolve) => { finish = resolve; });
  const shown: PresenceData[] = [];
  const status = new UsageStatus(
    () => ["claude", "codex"],
    (provider) => provider === "claude" ? slow : Promise.resolve({ windows: [{ label: "5-hour", usedPercent: 25 }] }),
    (presence) => { shown.push(presence); },
  );
  try {
    status.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(shown.at(-1)!.activities![0]!.state!, /Claude checking usage \| Codex 5h 25%/);
    status.stop();
    const count = shown.length;
    finish(undefined);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shown.length, count);
  } finally {
    status.stop();
  }
});
