import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUsage } from "../src/discord/panel.js";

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
