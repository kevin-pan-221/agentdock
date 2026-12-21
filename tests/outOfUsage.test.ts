import assert from "node:assert/strict";
import { test } from "node:test";
import { outOfUsage, usageBack } from "../src/outOfUsage.js";

const NOW = Date.parse("Dec 20, 2026 2:00 PM");
const at = (when: string) => Date.parse(when);

test("running out of usage is told apart from other failures, with when it comes back", () => {
  assert.equal(usageBack("Individual quota reached. Resets in 1h44m0s.", NOW), NOW + 104 * 60_000);
  assert.equal(usageBack("You've hit your usage limit. Resets in 45m.", NOW), NOW + 45 * 60_000);
  assert.equal(usageBack("You've hit your usage limit. Try again at 3:22 PM.", NOW), at("Dec 20, 2026 3:22 PM"));
  assert.equal(usageBack("You've hit your usage limit. Try again at 1:17 PM.", NOW), at("Dec 21, 2026 1:17 PM"), "a time already gone today is tomorrow's");
  assert.equal(usageBack("You've hit your usage limit. Try again at Dec 22nd, 2026 1:17 AM.", NOW), at("Dec 22, 2026 1:17 AM"));
  assert.equal(usageBack("You've hit your limit · resets 5pm (America/Los_Angeles)", NOW), at("Dec 20, 2026 5:00 PM"));
  assert.equal(usageBack("Monthly usage limit reached.", NOW), NOW + 60 * 60_000, "an hour when it doesn't say");
  for (const other of ["interrupted", "API Error: Your computer went to sleep mid-response.", "Failed to authenticate", "rate limited, retrying"]) assert.equal(usageBack(other, NOW), undefined, other);
});

test("an agent is out until its usage comes back", () => {
  const settings = new Map([["usageBack:codex", String(NOW + 60_000)]]);
  const store = { setting: (key: string) => settings.get(key) };
  assert.equal(outOfUsage(store, "codex", NOW), 60_000);
  assert.equal(outOfUsage(store, "codex", NOW + 60_000), undefined);
  assert.equal(outOfUsage(store, "claude", NOW), undefined);
});
