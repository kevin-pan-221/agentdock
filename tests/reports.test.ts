import assert from "node:assert/strict";
import { test } from "node:test";
import { collectReport, REPORT_QUIET_MS, type ReportPiece } from "../src/discord/reports.js";

const piece = (content: string, at: number, title?: string): ReportPiece => ({ content, createdTimestamp: at, embeds: title ? [{ title }] : [] });

test("another bot's report is collected whole, up to its outcome card, as one hand-off", async () => {
  let now = 0;
  const posted = [piece("## Report, part 1", 500)];
  const later = [
    () => posted.push(piece("part 2, mentioning @nova-codex again", 2_500)),
    () => posted.push(piece("-# Antigravity waits for Antigravity…\n-# Running `npm test`", 3_000), piece("-# Codex · gpt-6.3-astra\nBrief for @nova-codex: …", 4_500)),
    () => posted.push(piece("", 5_000, "Done")),
  ];
  const report = await collectReport(piece("@nova-codex Report", 0), async () => [...posted], async (ms) => {
    now += ms;
    later.shift()?.();
  }, () => now);
  assert.equal(report.ended, true, "the outcome card ends it");
  assert.deepEqual(report.pieces.map((p) => p.content), ["## Report, part 1", "part 2, mentioning @nova-codex again", "-# Codex · gpt-6.3-astra\nBrief for @nova-codex: …"], "in order, without the bot's notes, and labelled messages kept");
});

test("without an outcome card, a quiet spell ends the report, so a brief at the start of a long turn isn't held up", async () => {
  let now = 0;
  const report = await collectReport(piece("@robin-agents take the Android build", 0), async () => [], async (ms) => void (now += ms), () => now);
  assert.equal(report.ended, false);
  assert.ok(report.waitedMs >= REPORT_QUIET_MS && report.waitedMs < REPORT_QUIET_MS + 2_500);
});
