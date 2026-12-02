import assert from "node:assert/strict";
import { test } from "node:test";
import type { Guild } from "discord.js";
import { aliasBot, aliasName, aliasPrefix, Aliases, readRename } from "../src/discord/aliases.js";
import { Store, type Agent } from "../src/store.js";

const agent = (provider: Agent["provider"]): Agent => ({ id: provider, ownerId: "amy", provider, name: provider, model: null });

test("an agent's @name is the bot's name without 'agents', then the agent", () => {
  assert.equal(aliasPrefix("nova-agents"), "nova");
  assert.equal(aliasPrefix("Rob Agent"), "Rob");
  assert.equal(aliasPrefix("agents"), "agents", "a bot called just 'agents' keeps its name");
  assert.equal(aliasName("nova-agents", { provider: "codex" }), "nova-codex");
});

test("another bot's @name role is matched to that bot by its own role's name", () => {
  const roles = [
    { id: "1", name: "rob-agents", tags: { botId: "B" } },
    { id: "2", name: "nova agents", tags: { botId: "K" } },
  ];
  const guild = { roles: { cache: { find: (match: (role: (typeof roles)[number]) => boolean) => roles.find(match) } } } as unknown as Pick<Guild, "roles">;
  assert.equal(aliasBot(guild, { name: "rob-codex" }), "B");
  assert.equal(aliasBot(guild, { name: "nova-claude" }), "K");
  assert.equal(aliasBot(guild, { name: "devs" }), undefined);
  assert.equal(aliasBot(guild, { name: "rob-agents", tags: { botId: "B" } }), undefined, "a bot's own role isn't an alias");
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
  const held = new Set<string>();
  const me = {
    nickname: null as string | null,
    permissions: { has: () => canManage },
    roles: { cache: { has: (id: string) => held.has(id) }, add: async (id: string) => void held.add(id) },
    setNickname: async (nick: string | null) => void (me.nickname = nick),
  };
  const guild = {
    id: "g",
    name: "Test",
    client: { user: { id: "me" } },
    members: { me },
    roles: {
      cache: { find: (match: (role: unknown) => boolean) => [...roles.values()].find(match) },
      fetch: async (id: string) => roles.get(id) ?? null,
      create: async ({ name }: { name: string }) => make(name),
    },
  } as unknown as Guild;
  return { guild, roles, make, held, me };
}

test("syncing gives each agent a role, reuses one by the same name, and removes dropped agents' roles", async () => {
  const store = new Store(":memory:");
  const aliases = new Aliases(store, () => "nova-agents");
  const { guild, roles, make } = fakeGuild();
  make("nova-claude"); // Left from an earlier setup on another machine.

  assert.equal(await aliases.sync(guild, [agent("claude"), agent("codex")]), undefined);
  assert.deepEqual([...roles.values()].map((role) => role.name).sort(), ["nova-claude", "nova-codex"]);
  const codexRole = aliases.role("g", "codex")!;
  assert.equal(codexRole.name, "nova-codex");
  assert.equal(aliases.agentFor("g", codexRole.id), "codex");

  await aliases.sync(guild, [agent("codex")]);
  assert.deepEqual([...roles.values()].map((role) => role.name), ["nova-codex"]);
  assert.equal(aliases.role("g", "claude"), undefined);
  assert.deepEqual(aliases.roleIds("g"), [codexRole.id]);
});

test("without Manage Roles, syncing says what's missing and changes nothing", async () => {
  const store = new Store(":memory:");
  const { guild, roles } = fakeGuild(false);
  const problem = await new Aliases(store, () => "nova-agents").sync(guild, [agent("codex")]);
  assert.match(problem ?? "", /Manage Roles/);
  assert.equal(roles.size, 0);
});

test("the bot holds its own @name roles, so other bots can tell they're its agents", async () => {
  const store = new Store(":memory:");
  const { guild, held } = fakeGuild();
  const aliases = new Aliases(store, () => "nova-agents");
  await aliases.sync(guild, [agent("codex")]);
  assert.deepEqual([...held], [aliases.role("g", "codex")!.id]);
});

test("when Discord won't let the bot take its @name roles, it says how to fix the role order", async () => {
  const store = new Store(":memory:");
  const { guild, me } = fakeGuild();
  // Discord refuses roles above the bot's own, as after a re-invite moves its role to the bottom.
  Object.assign(me.roles, { add: async () => Promise.reject(new Error("Missing Permissions")), botRole: { name: "nova-agents" } });
  const problem = await new Aliases(store, () => "nova-agents").sync(guild, [agent("codex"), agent("claude")]);
  assert.equal(
    problem,
    "I couldn't give myself @nova-codex, @nova-claude in Test, so other bots may not tell these agents are mine. In Server Settings → Roles, drag my role (nova-agents) above them, then restart me.",
  );
});

test("/agents rename takes a short name, with or without '-agents'", () => {
  assert.deepEqual(readRename("orbit"), { prefix: "orbit" });
  assert.deepEqual(readRename("@Orbit-Agents"), { prefix: "Orbit" });
  assert.ok("problem" in readRename("two words"));
  assert.ok("problem" in readRename("a".repeat(26)));
});

test("a rename renames the roles in place and the nickname; the bot's own name undoes it", async () => {
  const store = new Store(":memory:");
  const { guild, me } = fakeGuild();
  const aliases = new Aliases(store, () => "nova-agents");
  await aliases.apply(guild, [agent("codex"), agent("claude")], false);
  const before = aliases.role("g", "codex")!.id;

  aliases.setPrefix("orbit");
  assert.deepEqual(await aliases.apply(guild, [agent("codex"), agent("claude")], true), []);
  assert.deepEqual(aliases.role("g", "codex"), { id: before, name: "orbit-codex" }, "same role, new name");
  assert.equal((await guild.roles.fetch(before))?.name, "orbit-codex");
  assert.equal(me.nickname, "orbit-agents");
  assert.equal(new Aliases(store, () => "nova-agents").prefix(), "orbit", "kept across restarts");

  aliases.setPrefix("nova");
  await aliases.apply(guild, [agent("codex"), agent("claude")], true);
  assert.equal(aliases.renamed(), false);
  assert.equal((await guild.roles.fetch(before))?.name, "nova-codex");
  assert.equal(me.nickname, null);
});

test("a rename is refused where a role or another bot already has the name", () => {
  const store = new Store(":memory:");
  const { guild, make } = fakeGuild();
  const aliases = new Aliases(store, () => "nova-agents");
  make("orbit-claude");
  assert.match(aliases.clash(guild, "orbit") ?? "", /already has a role called @orbit-claude/);
  const other = make("rob-agents") as { tags?: { botId: string } };
  other.tags = { botId: "B" };
  assert.match(aliases.clash(guild, "rob") ?? "", /another bot in Test already goes by rob \(<@B>\)/);
  assert.equal(aliases.clash(guild, "free"), undefined);
});

test("another bot's agents are known by the roles it holds, even after it's renamed", () => {
  const roles = [{ id: "1", name: "rob-agents", tags: { botId: "B" } }];
  const members = [{ id: "B", user: { bot: true }, roles: { cache: { has: (id: string) => id === "7" } } }];
  const guild = {
    roles: { cache: { find: (match: (role: (typeof roles)[number]) => boolean) => roles.find(match) } },
    members: { cache: { find: (match: (member: (typeof members)[number]) => boolean) => members.find(match) } },
  } as unknown as Pick<Guild, "roles">;
  assert.equal(aliasBot(guild, { id: "7", name: "orbit-codex" }), "B", "held by rob's bot, whatever it's called now");
  assert.equal(aliasBot(guild, { id: "8", name: "orbit-codex" }), undefined);
});
