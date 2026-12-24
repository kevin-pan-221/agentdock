import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnyThreadChannel } from "discord.js";
import type { Provider } from "../src/agents/types.js";
import { harness } from "./harness.js";

const OUT = "You've hit your usage limit. Resets in 3h.";

/** Codex leads Claude Code and Antigravity, which are both on their first briefs. */
async function team() {
  const h = harness(["api"], { worktrees: true });
  h.store.saveAgent({ id: "codex", ownerId: "amy", provider: "codex", name: "Codex", model: null });
  h.store.saveAgent({ id: "claude", ownerId: "amy", provider: "claude", name: "Claude Code", model: null });
  h.store.saveAgent({ id: "antigravity", ownerId: "amy", provider: "antigravity", name: "Antigravity", model: null });
  h.store.saveSession({ threadId: h.thread.id, agentId: "codex", project: "api", sessionId: null, status: "done", seenMessageId: null });
  h.store.setSetting(`supervisor:${h.thread.id}`, "codex");
  h.says.push("@Claude Code film the trailer. @Antigravity take screenshots.");
  await h.ping("amy", "launch the app");
  await h.settle();
  const last = (provider: Provider) => h.turns.findLastIndex((turn) => turn.provider === provider);
  const count = (provider: Provider) => h.turns.filter((turn) => turn.provider === provider).length;
  /** Ends an agent's latest turn. */
  const end = async (provider: Provider, error?: string) => {
    h.finishers[last(provider)]!(error ? { status: "failed", sessionId: provider, error } : { status: "completed", sessionId: provider });
    await h.settle();
    await h.settle();
  };
  /** Claude Code can take messages mid-turn; what it's told lands here. */
  const told: string[] = [];
  const listen = () => h.turns[last("claude")]!.handlers.steerable!(async (text) => (told.push(text), true));
  const takeOver = async (id: string) => {
    await h.router.supervise(h.thread as unknown as AnyThreadChannel, h.store.agent(id)!, [id]);
    await h.settle();
  };
  const notes = () => h.sent.map((message) => message.content ?? "").join("\n");
  const lead = () => h.router.supervisor(h.thread.id)?.id;
  await end("codex");
  return { ...h, last, count, end, told, listen, takeOver, notes, lead };
}

test("a supervisor that runs out of usage is replaced at once, by one that hears so while it works", async () => {
  const t = await team();
  t.listen();
  t.says.push("Shots done.");
  t.store.setSetting(`finalizing:${t.thread.id}`, "1"); // hears each report as it comes
  await t.end("antigravity");
  assert.equal(t.count("codex"), 2, "Codex reviews the report");
  await t.end("codex", OUT);
  assert.equal(t.lead(), "claude", "not Antigravity, which can't take messages mid-turn");
  assert.match(t.notes(), /\*\*Claude Code\*\* leads this thread now, as \*\*Codex\*\* is out of usage for 3h/);
  assert.equal(t.told.length, 1);
  assert.match(t.told[0]!, /^\(AgentDock:\) Codex ran out of usage.*You lead this thread now/s);
  assert.match(t.told[0]!, /launch the app/, "with the goal");
  assert.doesNotMatch(t.told[0]!, /film the trailer/);

  // It reports to nobody now, and its own finish is the end of the work.
  await t.end("claude");
  assert.equal(t.count("codex"), 2, "nothing more goes to Codex");
});

test("the report a lead ran out on goes to the one that takes over", async () => {
  const t = await team();
  t.listen();
  t.store.setSetting(`finalizing:${t.thread.id}`, "1");
  t.says.push("All five shots are in the folder.");
  await t.end("claude");
  assert.equal(t.count("codex"), 2);
  await t.end("codex", OUT);
  assert.equal(t.lead(), "claude");
  const prompt = t.turns[t.last("claude")]!.prompt;
  assert.equal(t.count("claude"), 2);
  assert.match(prompt, /You lead this thread now/);
  await t.end("claude");

  // Antigravity still owes a report. It names Codex, whose brief it had; Claude Code gets it.
  const before = t.count("claude");
  t.turns[t.last("antigravity")]!.handlers.onText("\n\n@Codex done: screenshots pushed");
  await t.end("antigravity");
  assert.equal(t.count("codex"), 2);
  assert.equal(t.count("claude"), before + 1);
  assert.match(t.turns[t.last("claude")]!.prompt, /Antigravity.*handed you this:[\s\S]*screenshots pushed/);
});

test("with nobody to take over, reports wait for the lead, and a brief to an agent that's out comes back", async () => {
  const t = await team();
  t.store.setAgentOff("antigravity", true);
  t.store.setSetting("usageBack:claude", String(Date.now() + 60 * 60_000));
  await t.ping("amy", "how is it going?");
  await t.settle();
  await t.end("codex", OUT);
  assert.equal(t.lead(), "codex");
  const before = t.count("codex");
  await t.end("claude");
  assert.equal(t.count("codex"), before);
  assert.match(t.notes(), /\*\*Codex\*\* is out of usage for 3h.*so this waits until then/);

  const other = await team();
  await other.end("antigravity");
  await other.end("claude");
  await other.end("codex");
  other.store.setSetting("usageBack:claude", String(Date.now() + 60 * 60_000));
  other.says.push("@Claude Code recut it.");
  await other.ping("amy", "make it shorter");
  await other.settle();
  const claude = other.count("claude");
  await other.end("codex");
  assert.equal(other.count("claude"), claude, "not woken only to fail");
  assert.match(other.turns[other.last("codex")]!.prompt, /AgentDock check-in:\nClaude Code is out of usage for 1h.*didn't get what you just handed it/);
});

test("what a lead adds reaches a helper at work for it, but not one at work for someone else", async () => {
  const t = await team();
  t.listen();
  t.says.push("@Claude Code leave the music out.");
  await t.ping("amy", "no generated music please");
  await t.settle();
  await t.end("codex");
  assert.equal(t.told.length, 1);
  assert.match(t.told[0]!, /^\(AgentDock: Codex \(an agent on this bot\) adds, while you work:\) .*leave the music out/s);
  assert.equal(t.count("claude"), 1);

  t.turns[t.last("antigravity")]!.handlers.onText("\n\n@Claude Code which folder are you using?");
  await t.end("antigravity");
  assert.equal(t.told.length, 1, "Antigravity's question waits, as this turn answers Codex");
  await t.end("claude");
  assert.match(t.turns[t.last("claude")]!.prompt, /which folder are you using/);
});

test("take over moves what the old lead was owed, tells a new lead at work, and wakes nobody otherwise", async () => {
  const t = await team();
  t.listen();
  await t.takeOver("claude");
  assert.match(t.told[0]!, /A person put you in charge instead of Codex\. You lead this thread now/);
  const codex = t.count("codex");
  await t.end("antigravity");
  assert.equal(t.count("codex"), codex, "the report goes to the new lead");
  await t.end("claude");
  assert.match(t.turns[t.last("claude")]!.prompt, /Antigravity \(an agent on this bot\) handed you this/);
  assert.equal(t.count("codex"), codex, "nor does the new lead report to the old one");

  const idle = await team();
  await idle.end("antigravity");
  await idle.end("claude");
  await idle.end("codex");
  const turns = idle.turns.length;
  await idle.takeOver("claude");
  assert.equal(idle.turns.length, turns);
});

test("after /finalize is over, the next request says so, once", async () => {
  const t = await team();
  t.store.setSetting(`finalizing:${t.thread.id}`, "1");
  await t.ping("amy", "how far are you?");
  await t.settle();
  assert.doesNotMatch(t.turns.at(-1)!.prompt, /was finalized before this/, "the helpers are still finishing");
  await t.end("codex");
  await t.end("antigravity");
  await t.end("codex");
  await t.end("claude");
  await t.end("codex");
  assert.deepEqual(t.router.running(), []);
  await t.ping("amy", "continue");
  await t.settle();
  assert.match(t.turns.at(-1)!.prompt, /continue\n\n\(AgentDock: this thread was finalized before this/);
  await t.end("codex");
  await t.ping("amy", "and the docs");
  await t.settle();
  assert.doesNotMatch(t.turns.at(-1)!.prompt, /was finalized before this/);
});
