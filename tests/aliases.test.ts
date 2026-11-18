import assert from "node:assert/strict";
import { test } from "node:test";
import type { Guild } from "discord.js";
import { aliasBot, aliasName, aliasPrefix, Aliases } from "../src/discord/aliases.js";
import { Store, type Agent } from "../src/store.js";

const agent = (provider: Agent["provider"]): Agent => ({ id: provider, ownerId: "amy", provider, name: provider, model: null });

test("an agent's @name is the bot's name without 'agents', then the agent", () => {
  assert.equal(aliasPrefix("kpan-agents"), "kpan");
  assert.equal(aliasPrefix("Bub Agent"), "Bub");
  assert.equal(aliasPrefix("agents"), "agents", "a bot called just 'agents' keeps its name");
  assert.equal(aliasName("kpan-agents", { provider: "codex" }), "kpan-codex");
});

test("another bot's @name role is matched to that bot by its own role's name", () => {
  const roles = [
    { id: "1", name: "bub-agents", tags: { botId: "B" } },
    { id: "2", name: "kpan agents", tags: { botId: "K" } },
  ];
  const guild = { roles: { cache: { find: (match: (role: (typeof roles)[number]) => boolean) => roles.find(match) } } } as unknown as Pick<Guild, "roles">;
  assert.equal(aliasBot(guild, { name: "bub-codex" }), "B");
  assert.equal(aliasBot(guild, { name: "kpan-claude" }), "K");
  assert.equal(aliasBot(guild, { name: "devs" }), undefined);
  assert.equal(aliasBot(guild, { name: "bub-agents", tags: { botId: "B" } }), undefined, "a bot's own role isn't an alias");
});

function fakeGuild(canManage = true) {
  const roles = new Map<string, { id: string; name: string; mentionable: boolean; managed: boolean; editable: boolean; edit: (update: object) => Promise<unknown>; delete: () => Promise<void> }>();
  let next = 100;
  const make = (name: string) => {
    const role = {
      id: String(next++),
      name,
      mentionable: true,
      managed: false,
      editable: true,
      edit: async (update: object) => Object.assign(role, update),
      delete: async () => void roles.delete(role.id),
    };
    roles.set(role.id, role);
    return role;
  };
  const guild = {
    id: "g",
    name: "Test",
    members: { me: { permissions: { has: () => canManage } } },
    roles: {
      cache: { find: (match: (role: unknown) => boolean) => [...roles.values()].find(match) },
      fetch: async (id: string) => roles.get(id) ?? null,
      create: async ({ name }: { name: string }) => make(name),
    },
  } as unknown as Guild;
  return { guild, roles, make };
}

test("syncing gives each agent a role, reuses one by the same name, and removes dropped agents' roles", async () => {
  const store = new Store(":memory:");
  const aliases = new Aliases(store, () => "kpan-agents");
  const { guild, roles, make } = fakeGuild();
  make("kpan-claude"); // Left from an earlier setup on another machine.

  assert.equal(await aliases.sync(guild, [agent("claude"), agent("codex")]), undefined);
  assert.deepEqual([...roles.values()].map((role) => role.name).sort(), ["kpan-claude", "kpan-codex"]);
  const codexRole = aliases.role("g", "codex")!;
  assert.equal(codexRole.name, "kpan-codex");
  assert.equal(aliases.agentFor("g", codexRole.id), "codex");

  await aliases.sync(guild, [agent("codex")]);
  assert.deepEqual([...roles.values()].map((role) => role.name), ["kpan-codex"]);
  assert.equal(aliases.role("g", "claude"), undefined);
  assert.deepEqual(aliases.roleIds("g"), [codexRole.id]);
});

test("without Manage Roles, syncing says what's missing and changes nothing", async () => {
  const store = new Store(":memory:");
  const { guild, roles } = fakeGuild(false);
  const problem = await new Aliases(store, () => "kpan-agents").sync(guild, [agent("codex")]);
  assert.match(problem ?? "", /Manage Roles/);
  assert.equal(roles.size, 0);
});
