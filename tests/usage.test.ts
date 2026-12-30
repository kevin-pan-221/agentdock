import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUsage } from "../src/discord/panel.js";
import { usageLeft } from "../src/router.js";

test("a lead reads what's left of an agent's tightest limit", () => {
  const now = 1_900_000_000_000;
  const hour = 3_600_000;
  const windows = [
    { label: "5-hour", usedPercent: 20, resetsAt: now + hour },
    { label: "Weekly", usedPercent: 85, resetsAt: now + 3 * hour },
    { label: "Weekly (Opus)", usedPercent: 96, resetsAt: now + 3 * hour },
  ];
  assert.equal(usageLeft({ windows }, "Sonnet 5.6", now), "15% usage left for 3h 0m", "another model's limit doesn't count");
  assert.equal(usageLeft({ windows }, "Opus 5.6", now), "4% usage left for 3h 0m");
  assert.equal(usageLeft({ windows: windows.slice(0, 1) }, "", now), "80% usage left", "no need to say when it's back");
  assert.equal(usageLeft({ windows: [{ label: "5-hour", usedPercent: 99, resetsAt: now - 1 }] }, "", now), undefined, "since reset");
  assert.equal(usageLeft(undefined), undefined);
});

test("usage shows a bar, a percentage and a relative reset time per window", () => {
  const text = formatUsage("rob", {
    plan: "max",
    windows: [
      { label: "5-hour", usedPercent: 42, resetsAt: 1_900_000_000_000 },
      { label: "Weekly", usedPercent: 130 },
    ],
  });
  assert.equal(text, "**rob** · max plan\n5-hour `▓▓▓▓░░░░░░` 42% · resets <t:1900000000:R>\nWeekly `▓▓▓▓▓▓▓▓▓▓` 100%");
  assert.equal(formatUsage("rob", undefined), "**rob** · its CLI doesn't report usage");
});
