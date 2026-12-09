import assert from "node:assert/strict";
import { test } from "node:test";
import { modelOptions, nextEffort } from "../src/discord/panel.js";

test("the model menu never repeats a value, which Discord would refuse to show", () => {
  // Claude Code lists its own "default" model, the case that kept its settings from opening.
  const options = modelOptions([
    { value: "default", label: "Default (recommended)" },
    { value: "opus", label: "Opus" },
    { value: "opus", label: "Opus again" },
    { value: "sonnet", label: "Sonnet" },
  ]);
  assert.deepEqual(options.map((option) => option.value), ["default", "opus", "sonnet"]);
  assert.equal(modelOptions(Array.from({ length: 40 }, (_, index) => ({ value: `m${index}`, label: `M${index}` }))).length, 24, "Discord's 25-option limit, with room for the current model");
});

test("the effort button goes low, medium, high, then back to the CLI's default", () => {
  assert.deepEqual([undefined, "low", "medium", "high"].map((effort) => nextEffort(effort as never)), ["low", "medium", "high", undefined]);
});
