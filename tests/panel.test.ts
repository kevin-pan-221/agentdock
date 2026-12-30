import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModalSubmitInteraction } from "discord.js";
import { cleanStrengths, usualStrengths } from "../src/agents/strengths.js";
import type { CommandContext } from "../src/discord/commands.js";
import { AgentsPanel, modelOptions, nextEffort } from "../src/discord/panel.js";
import { amysCodex, harness } from "./harness.js";

test("only the owner says what an agent is good at, and empty goes back to what its model is known for", async () => {
  const { store, router, access } = harness(["web"]);
  const panel = new AgentsPanel({ store, router, access } as unknown as CommandContext);
  const press = async (user: string, strengths: string) => {
    const said: { content: string; components?: { toJSON(): unknown }[] }[] = [];
    const form = { customId: `panel:strengths:${amysCodex.id}`, user: { id: user }, isModalSubmit: () => true, fields: { getTextInputValue: () => strengths }, deferUpdate: async () => {}, reply: async (view: never) => void said.push(view), editReply: async (view: never) => void said.push(view) };
    assert.equal(await panel.handle(form as unknown as ModalSubmitInteraction), true);
    return said[0]!;
  };
  assert.match((await press("nic", "bad at everything")).content, /Only the bot's owner/);
  assert.equal(store.agentStrengths(amysCodex.id), undefined);
  const view = await press("amy", "  good at **3D**\n@everyone ");
  assert.match(view.content, /For leads:\*\* good at 3D everyone/);
  for (const component of view.components!) component.toJSON();
  await press("amy", " ");
  assert.equal(store.agentStrengths(amysCodex.id), undefined);
});

test("the form for what an agent is good at is one Discord takes", async () => {
  const { store, router, access } = harness(["web"]);
  const panel = new AgentsPanel({ store, router, access } as unknown as CommandContext);
  let form: { toJSON(): { components: unknown[] } } | undefined;
  const click = { customId: `panel:strengths:${amysCodex.id}`, user: { id: "amy" }, isModalSubmit: () => false, isMessageComponent: () => true, isButton: () => true, isStringSelectMenu: () => false, showModal: async (modal: never) => void (form = modal) };
  assert.equal(await panel.handle(click as unknown as ModalSubmitInteraction), true);
  assert.equal(form!.toJSON().components.length, 1);
});

test("strengths come from the model until the owner says otherwise", () => {
  assert.match(usualStrengths("codex", "GPT-6.3-Astra")!, /3D/);
  assert.match(usualStrengths("antigravity")!, /may not see screenshots/);
  assert.equal(usualStrengths("claude", "Opus 5.6"), undefined);
  assert.equal(cleanStrengths("x".repeat(300)).length, 100);
});

test("the model menu never repeats a value, which Discord would refuse to show", () => {
  // A CLI may list its own "default" model, the case that kept Claude Code's settings from opening.
  const options = modelOptions([
    { value: "default", label: "Default" },
    { value: "opus", label: "Opus" },
    { value: "opus", label: "Opus again" },
    { value: "sonnet", label: "Sonnet" },
  ]);
  assert.deepEqual(options.map((option) => option.value), ["default", "opus", "sonnet"]);
  assert.equal(options[0]!.label, "Default", "not known");
  assert.equal(modelOptions([{ value: "opus", label: "Opus 5.6", isDefault: true }])[0]!.label, "Opus 5.6 (its default)");
  assert.equal(modelOptions(Array.from({ length: 40 }, (_, index) => ({ value: `m${index}`, label: `M${index}` }))).length, 24, "Discord's 25-option limit, with room for the current model");
});

test("the effort button goes low, medium, high, then back to the CLI's default", () => {
  assert.deepEqual([undefined, "low", "medium", "high"].map((effort) => nextEffort(effort as never)), ["low", "medium", "high", undefined]);
});
