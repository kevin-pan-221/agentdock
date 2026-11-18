import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answeringAgent } from "../src/bot.js";
import { Aliases } from "../src/discord/aliases.js";
import { agentFromMention, COMMANDS, setAgentOn } from "../src/discord/commands.js";
import { Store, type Agent } from "../src/store.js";

const agent = (provider: Agent["provider"]): Agent => ({ id: provider, ownerId: "amy", provider, name: provider === "codex" ? "Codex" : provider, model: null });

function setup() {
  const store = new Store(":memory:");
  for (const provider of ["claude", "codex", "antigravity"] as const) store.saveAgent(agent(provider));
  store.setSetting("alias:g:codex", "601");
  store.setSetting("alias:g:claude", "602");
  const context = { store, aliases: new Aliases(store, () => "kpan-agents") };
  const roles = [
    { id: "601", name: "kpan-codex", tags: null },
    { id: "700", name: "kpan-agents", tags: { botId: "999" } },
    { id: "800", name: "bub-agents", tags: { botId: "888" } },
    { id: "801", name: "bub-codex", tags: null },
    { id: "900", name: "devs", tags: null },
  ];
  const interaction = (picked: { user?: { id: string; bot: boolean; toString(): string }; role?: { id: string; name: string } }) =>
    ({
      guildId: "g",
      guild: { roles: { cache: { find: (match: (role: (typeof roles)[number]) => boolean) => roles.find(match) } } },
      client: { user: { id: "999" } },
      options: { get: () => picked },
    }) as never;
  const role = (id: string) => ({ ...roles.find((candidate) => candidate.id === id)!, toString: () => `<@&${id}>` });
  return { store, context, interaction, role };
}

test("an agent's @name picks that agent; anything else is explained", () => {
  const { context, interaction, role } = setup();
  assert.deepEqual(agentFromMention(context, interaction({ role: role("601") })), { agent: agent("codex") });
  const problem = (picked: Parameters<typeof interaction>[0]) => {
    const result = agentFromMention(context, interaction(picked));
    return "problem" in result ? result.problem : assert.fail("expected a problem");
  };
  assert.match(problem({ user: { id: "5", bot: false, toString: () => "<@5>" } }), /^<@5> is a person, not one of my agents\. Pick one of mine: <@&601>, <@&602>\.$/);
  assert.match(problem({ user: { id: "999", bot: true, toString: () => "<@999>" } }), /^That's me, the whole bot\./);
  assert.match(problem({ role: role("700") }), /^That's my own role, for the whole bot\./);
  assert.match(problem({ role: role("801") }), /^<@&801> is one of <@888>'s agents, not mine\./);
  assert.match(problem({ role: role("900") }), /^<@&900> isn't one of my agents\./);
});

test("turning an agent off and on is harmless to repeat, says where it stands, and keeps its setup", () => {
  const { store, context } = setup();
  store.saveSession({ threadId: "t1", agentId: "codex", project: "api", sessionId: "s1", status: "done", seenMessageId: null });
  assert.match(setAgentOn(context, agent("codex"), false), /^\*\*Codex\*\* is off\. Its setup, sessions and @name stay; anything it's already working on or has queued still finishes/);
  assert.equal(setAgentOn(context, agent("codex"), false), "**Codex** is already off.");
  assert.equal(store.agentOff("codex"), true);
  assert.equal(store.agentOff("claude"), false, "only that agent");
  assert.match(setAgentOn(context, agent("codex"), true), /^\*\*Codex\*\* is on again/);
  assert.equal(setAgentOn(context, agent("codex"), true), "**Codex** is already on.");
  assert.equal(store.session("t1", "codex")?.sessionId, "s1");
  assert.equal(store.setting("alias:g:codex"), "601", "its @name stays, so it can be turned back on by it");
});

test("an agent stays off across restarts", () => {
  const file = join(mkdtempSync(join(tmpdir(), "agentdock-")), "state.sqlite");
  const before = new Store(file);
  before.saveAgent(agent("codex"));
  before.setAgentOff("codex", true);
  before.close();
  const after = new Store(file);
  assert.equal(after.agentOff("codex"), true);
  after.close();
});

test("requests naming no agent go to one that's on, or to none when all are off", () => {
  const { store } = setup();
  store.setSetting("agent:t1", "codex");
  assert.equal(answeringAgent(store, "t1")?.id, "codex");
  store.setAgentOff("codex", true);
  const firstOn = store.agents().find((other) => !store.agentOff(other.id))?.id;
  assert.equal(answeringAgent(store, "t1")?.id, firstOn, "the thread's agent is off, so the first one on answers");
  store.setSetting("defaultAgent", "claude");
  assert.equal(answeringAgent(store, "t1")?.id, "claude", "the owner's default, when it's on");
  for (const id of ["claude", "antigravity"]) store.setAgentOff(id, true);
  assert.equal(answeringAgent(store, "t1"), undefined);
});

test("/agents keeps the settings panel as a subcommand beside enable, disable and rename", () => {
  const agents = COMMANDS.find((command) => command.name === "agents") as { options?: { name: string; options?: { name: string; type: number; required?: boolean }[] }[] };
  assert.deepEqual(agents.options?.map((option) => option.name), ["settings", "disable", "enable", "rename"]);
  const disable = agents.options?.find((option) => option.name === "disable");
  assert.deepEqual(disable?.options?.map(({ name, type, required }) => ({ name, type, required })), [{ name: "agent", type: 9, required: true }], "a required mentionable");
});
