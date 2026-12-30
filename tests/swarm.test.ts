import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection, TextChannel, type AnyThreadChannel, type Guild, type Message } from "discord.js";
import { Access } from "../src/access.js";
import { Aliases } from "../src/discord/aliases.js";
import { startSwarm } from "../src/discord/commands.js";
import { Prompts } from "../src/discord/prompts.js";
import { leadNote, Swarms } from "../src/discord/swarm.js";
import type { AgentHost, HostTurn } from "../src/hosts/types.js";
import type { Usage } from "../src/agents/types.js";
import { Router } from "../src/router.js";
import { Store } from "../src/store.js";

const AMY = "300";
const NIC = "400";
const ROLES: Record<string, { name: string; botId?: string }> = {
  "1": { name: "amy-agents", botId: "901" },
  "2": { name: "nic-agents", botId: "902" },
  "3": { name: "rob-agents", botId: "903" },
  "11": { name: "amy-codex" },
  "12": { name: "amy-claude" },
  "21": { name: "nic-codex" },
  "22": { name: "nic-claude" },
  "31": { name: "rob-codex" },
};

interface Sent {
  id: string;
  content: string;
  author: { id: string; bot: boolean; username: string; displayName: string };
  editedTimestamp?: number;
  pinned?: boolean;
  [key: string]: unknown;
}

/** One server with Amy's, Nic's and Rob's bots. Amy's and Nic's run; every message reaches both, as on Discord. */
function server({ answersMs = 200, copyMs = 100 } = {}) {
  const posted: Sent[] = [];
  let next = 1000;
  const bots: { id: string; swarms: Swarms }[] = [];
  const working: Promise<unknown>[] = [];
  const roles = new Collection<string, unknown>();
  const guild = {
    id: "g",
    roles: { cache: roles },
    members: {
      cache: new Collection(),
      fetch: async (id: string) => ({ id, displayName: id === AMY ? "Amy" : "Nic", user: { username: id }, roles: ["friends"] }),
      search: async () => new Map(),
    },
  } as unknown as Guild;
  for (const [id, { name, botId }] of Object.entries(ROLES)) roles.set(id, { id, name, guild, mentionable: !botId, managed: Boolean(botId), tags: botId ? { botId } : null });

  /** The thread as one bot or person sees it: what they send is theirs. */
  const added: string[] = [];
  const names: string[] = [];
  const threadFor = (author: string): AnyThreadChannel =>
    ({
      id: "t1",
      name: "New swarm",
      guild,
      guildId: "g",
      parent: null,
      isThread: () => true,
      toString: () => "<#t1>",
      client: { user: { id: author } },
      members: { add: async (id: string) => void added.push(id) },
      setName: async (name: string) => void names.push(name),
      sendTyping: async () => {},
      messages: {
        fetch: async (what: string | { message?: string; before?: string; limit?: number }) => {
          const one = typeof what === "string" ? what : what.message;
          if (one) return posted.find((message) => message.id === one) ?? Promise.reject(new Error("Unknown Message"));
          const { before, limit = 50 } = what as { before?: string; limit?: number };
          return new Collection(posted.filter((message) => !before || BigInt(message.id) < BigInt(before)).slice(-limit).reverse().map((message) => [message.id, message]));
        },
      },
      send: async (message: { content?: string; reply?: { messageReference: string }; allowedMentions?: { users?: string[] }; embeds?: unknown[] }) => post(author, message.content ?? "", message),
    }) as unknown as AnyThreadChannel;
  const seenBy = (id: string, sent: Sent) => Object.assign(Object.create(sent) as object, { channel: threadFor(id) }) as unknown as Message;
  function post(author: string, content: string, more: { reply?: { messageReference: string }; allowedMentions?: { users?: string[] }; embeds?: unknown[]; files?: string[] } = {}): Sent {
    const bot = author.startsWith("9");
    const sent: Sent = {
      id: String(next++),
      content,
      cleanContent: content,
      createdTimestamp: next,
      author: { id: author, bot, username: author, displayName: author },
      member: { displayName: author === AMY ? "Amy" : author, roles: ["friends"] },
      embeds: more.embeds ?? [],
      attachments: new Map((more.files ?? []).map((name) => [name, { name, url: `https://cdn.discordapp.com/attachments/1/2/${name}`, size: 10 }])),
      pings: more.allowedMentions?.users ?? [],
      mentions: { users: new Collection(), roles: new Collection([...content.matchAll(/<@&(\d+)>/g)].map((match) => [match[1]!, roles.get(match[1]!)])), repliedUser: null },
      reference: more.reply ? { messageId: more.reply.messageReference } : null,
      guild,
      replies: [] as string[],
      reactions: { cache: new Map() },
      react: async (emoji: string) => void ((sent.reacted as string[]) ??= []).push(emoji),
      reply: async ({ content: text }: { content: string }) => void (sent.replies as string[]).push(text),
      edit: async (update: { content?: string }) => {
        if (update.content === undefined) return;
        sent.content = update.content;
        sent.editedTimestamp = 1;
        for (const { id, swarms } of bots) if (id !== author) working.push(swarms.hearEdit(seenBy(id, sent)));
      },
      delete: async () => {},
      pin: async () => void (sent.pinned = true),
    };
    posted.push(sent);
    for (const { id, swarms } of bots)
      if (id !== author) {
        const seen = seenBy(id, sent);
        working.push(bot ? swarms.hear(seen) : swarms.answer(seen));
      }
    return sent;
  }

  /** A bot with Codex and Claude, the real router and a machine that has `projects`. */
  function bot(id: string, owner: string, roleIds: [string, string], projects: string[]) {
    const store = new Store(":memory:");
    for (const [index, provider] of (["codex", "claude"] as const).entries()) {
      store.saveAgent({ id: provider, ownerId: owner, provider, name: provider === "codex" ? "Codex" : "Claude Code", model: null });
      store.setSetting(`alias:g:${provider}`, roleIds[index]!);
    }
    const turns: HostTurn[] = [];
    const finish: (() => void)[] = [];
    const clones: string[] = [];
    let cloning = async () => {};
    const host = {
      online: true,
      allows: "full",
      projects: async () => projects,
      inProject: () => undefined,
      models: async () => [],
      usage: async () => undefined as Usage | undefined,
      machine: async () => undefined as string | undefined,
      createProject: async (name: string) => (projects.push(name), name),
      cloneProject: async (repo: string) => {
        clones.push(repo);
        await cloning();
        projects.push(repo.split("/")[1]!);
        return repo.split("/")[1]!;
      },
      saveAttachments: async (_project: string, files: { name: string }[]) => ({ saved: files.map((file) => `.agentdock/uploads/${file.name}`), problems: [] }),
      runTurn: (_provider: string, turn: HostTurn) => {
        turns.push(turn);
        return new Promise((resolve) => finish.push(() => resolve({ status: "completed", sessionId: "s" })));
      },
    };
    const access = new Access(() => owner, store);
    const aliases = new Aliases(store, () => Object.values(ROLES).find((role) => role.botId === id)!.name);
    const router = new Router(store, host as unknown as AgentHost, new Prompts(), access, () => `<@${id}>`, aliases);
    const github = {
      repos: new Map([["web", "nova/web"]]),
      published: [] as string[],
      invites: [] as string[],
      login: undefined as string | undefined,
    };
    const swarms = new Swarms(
      store,
      router,
      aliases,
      access,
      () => id,
      {
        repo: async (project) => github.repos.get(project),
        publish: async (project) => {
          if (project !== "fresh") return undefined;
          github.published.push(project);
          github.repos.set(project, "amy/fresh");
          return { repo: "amy/fresh" };
        },
        login: async () => github.login,
        invite: async (repo, login) => (github.invites.push(`${repo} ${login}`), true),
      },
      { answersMs, copyMs, inviteMs: 60, retryMs: 10 },
    );
    bots.push({ id, swarms });
    return { id, store, host, access, aliases, router, swarms, turns, finish, clones, github, slowClone: (wait: () => Promise<void>) => void (cloning = wait) };
  }
  const amy = bot("901", AMY, ["11", "12"], ["api", "web"]);
  const nic = bot("902", NIC, ["21", "22"], ["web"]);
  nic.access.audience = "everyone";
  const settle = async () => {
    for (let quiet = 0; quiet < 3; quiet++) {
      const before = working.length;
      await Promise.all(working);
      for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
      if (working.length !== before) quiet = -1;
    }
  };
  /** Says something in the thread, and waits for everything it sets off. */
  const say = async (who: string, content: string, files?: string[]) => {
    const sent = post(who, content, { files });
    await settle();
    return sent;
  };
  const opener = { send: async ({ content }: { content: string }) => ({ startThread: async () => (names.push("opened"), (opened.push(content), threadFor("901"))) }) } as unknown as TextChannel;
  const opened: string[] = [];
  const open = async (lead = "codex") => {
    await amy.swarms.open(opener, amy.store.agent(lead)!, AMY, guild);
    await settle();
  };
  const from = (id: string) => posted.filter((message) => message.author.id === id).map((message) => message.content);
  return { posted, post, say, settle, open, opener, opened, added, names, amy, nic, from, threadFor, guild };
}

test("a swarm goes from directory to goal to roll call, then its lead plans with everyone who's in", async () => {
  const s = server();
  s.nic.store.saveAgent({ ...s.nic.store.agent("codex")!, model: "gpt-test" });
  await s.open();
  assert.match(s.opened[0]!, /\*\*@amy-codex\*\*, started by <@300>/);
  assert.deepEqual(s.added, [AMY], "whoever asked is in the thread");
  assert.match(s.from("901").at(-1)!, /^Which directory is this task in/);
  await s.say(AMY, "web");
  const question = s.posted.at(-1)!;
  assert.match(question.content, /What's the swarm's goal\?/);
  assert.deepEqual(question.pings, [AMY]);
  assert.equal(s.amy.turns.length, 0, "nothing starts before the goal");

  await s.say(NIC, "I have an idea");
  assert.equal(s.amy.turns.length, 0, "only whoever started it gives the goal");
  await s.say(AMY, "Build a todo app\nwith sync");
  const who = s.from("901").find((content) => content.includes("Who's in"))!;
  assert.deepEqual(who.split("\n").slice(1).sort(), ["✅ @amy-claude", "✅ @amy-codex · leads", "✅ @nic-claude", "✅ @nic-codex · gpt-test", "❌ @rob-codex · no answer"], "with its model, where the bot knows it");
  assert.ok(!s.from("901").some((content) => content.includes("Roll call")), "the question became the answer");
  assert.equal(s.names.at(-1), "Build a todo app");

  const note = s.posted.find((message) => message.pinned)!.content;
  assert.match(note, /👑 \*\*@amy-codex\*\* · supervisor/);
  for (const name of ["amy-claude", "nic-codex", "nic-claude"]) assert.match(note, new RegExp(`[├└] @${name}`));
  assert.doesNotMatch(note, /rob-codex/);
  assert.equal(s.amy.turns.length, 1);
  assert.equal(s.nic.turns.length, 0, "the rest wait for the lead's word");
  const prompt = s.amy.turns[0]!.prompt;
  assert.equal(s.amy.turns[0]!.project, "web");
  assert.match(prompt, /Build a todo app\nwith sync/);
  assert.match(prompt, /@nic-codex/);
  assert.match(prompt, /Not available: rob-codex \(no answer\)/);
  assert.match(prompt, /You're this thread's supervisor/);
  assert.match(prompt, /@nic-codex \(gpt-test\)/);
  assert.match(prompt, /belong to Nic\. Only an owner can/);
  assert.match(prompt, /for anything people see or play, a screenshot or clip you've opened and looked at/);
  assert.equal(s.amy.store.setting("owners:t1"), JSON.stringify([NIC]), "the lead's bot lets it mention Nic");
  s.amy.turns[0]!.handlers.onText("[note]Goal: a todo app.[/note]\n@Nic, a stronger model for nic-claude would help with sync.");
  s.amy.finish[0]!();
  await s.settle();
  const asking = s.posted.find((message) => message.content.includes("a stronger model"))!;
  assert.match(asking.content, /<@400>, a stronger model/);
  assert.ok((asking.pings as string[]).includes(NIC), "Nic is really pinged");

  // Nic's bot knows whose work this is and where it goes, so the lead's brief starts at once.
  const thread = s.threadFor("902");
  assert.equal((await s.nic.swarms.goal(thread))?.author.id, AMY);
  assert.equal(s.nic.router.threadDirectory("t1"), "web");
  const before = s.amy.turns.length;
  await s.say(AMY, "also dark mode");
  assert.equal(s.amy.turns.length, before);
  assert.equal(s.from("901").filter((content) => content.includes("Who's in")).length, 1, "set up now, so a plain message is just talk again");
  assert.equal(s.amy.store.setting("team:t1"), JSON.stringify(["amy-codex", "amy-claude", "nic-claude", "nic-codex"]), "whoever is tagged later joins these");
});

test("with one place to work, the goal is asked for right away; the lead can be any of the bot's agents", async () => {
  const s = server();
  (await (s.amy.router as unknown as { host: AgentHost }).host.projects()).splice(0, 1);
  await s.open("claude");
  assert.match(s.from("901").at(-1)!, /What's the swarm's goal/);
  await s.say(AMY, "<@&12> Tidy the docs");
  assert.match(s.posted.find((message) => message.pinned)!.content, /👑 \*\*@amy-claude\*\*/);
  assert.match(s.amy.turns[0]!.prompt, /(?<!@amy-claude )Tidy the docs/);
  assert.equal(s.amy.store.setting("agent:t1"), "claude", "it also answers here when nobody is named");
});

test("agents that aren't open to the person, are off, or can only read say so", async () => {
  const s = server();
  s.nic.access.audience = "me";
  s.amy.store.setAgentOff("claude", true);
  await s.open();
  await s.say(AMY, "web");
  await s.say(AMY, "Go");
  const who = s.from("901").find((content) => content.includes("Who's in"))!;
  assert.match(who, /❌ @nic-codex · not open to you/);
  assert.match(who, /❌ @amy-claude · turned off/);
  assert.equal(await s.nic.swarms.goal(s.threadFor("902")), undefined, "a bot that isn't in takes nobody's word");
  assert.equal(s.amy.store.setting("owners:t1"), "[]", "whose agents are all out isn't asked for anything");
  assert.ok(!s.posted.some((message) => message.pinned), "one agent needs no shared note");
  assert.match(s.amy.turns[0]!.prompt, /it's yours alone/);

  const reading = server();
  reading.nic.store.setSetting("level", "read");
  reading.nic.store.setSetting("usageBack:claude", String(Date.now() + 90 * 60_000));
  await reading.open();
  await reading.say(AMY, "web");
  await reading.say(AMY, "Go");
  assert.match(reading.amy.turns[0]!.prompt, /@nic-codex \(read only\)/);
  assert.match(reading.amy.turns[0]!.prompt, /nic-claude \(out of usage for 1h (29|30)m\)/);
});

test("a bot without the repository copies it first, and is out when it can't in time", async () => {
  const without = async (clone: () => Promise<void>, directory = "web") => {
    const s = server();
    (await (s.nic.router as unknown as { host: AgentHost }).host.projects()).splice(0);
    s.nic.slowClone(clone);
    s.nic.github.login = "nic-gh";
    await s.open();
    await s.say(AMY, directory);
    await s.say(AMY, "Go");
    return { clones: s.nic.clones, who: s.from("901").find((content) => content.includes("Who's in"))!, here: s.from("902").find((content) => content.startsWith("🙋"))! };
  };
  const quick = await without(async () => {});
  assert.deepEqual(quick.clones, ["nova/web"]);
  assert.match(quick.who, /✅ @nic-codex/);
  assert.match((await without(() => new Promise((resolve) => setTimeout(resolve, 400)))).who, /❌ @nic-codex · still copying/);
  assert.match((await without(async () => Promise.reject(new Error("no access")))).who, /❌ @nic-codex · no access to the repo/);
  const local = await without(async () => {}, "api");
  assert.deepEqual(local.clones, [], "no GitHub repository to copy");
  assert.match(local.who, /❌ @nic-codex · `api` is only on the lead's machine, not on GitHub/);
  // Nic's own `api` is another folder that shares the name: working there, his work would never reach Amy's.
  const twin = server();
  (await (twin.nic.router as unknown as { host: AgentHost }).host.projects()).push("api");
  await twin.open();
  await twin.say(AMY, "api");
  await twin.say(AMY, "Go");
  assert.match(twin.from("901").find((content) => content.includes("Who's in"))!, /❌ @nic-codex · `api` is only on the lead's machine, not on GitHub/);
  assert.equal(twin.nic.router.threadDirectory("t1"), undefined);
  assert.doesNotMatch(local.here, /github:/, "a login is only for a repo it can't see");
  const nowhere = await without(async () => {}, "none");
  assert.match(nowhere.who, /✅ @nic-codex/, "work that needs no directory needs no copy");
});

test("a new directory goes on GitHub for the other bots, and those that can't see it are invited", async () => {
  const s = server();
  s.nic.github.login = "nic-gh";
  s.nic.slowClone(async () => Promise.reject(new Error("no access")));
  await s.open();
  await s.say(AMY, "new fresh");
  await s.say(AMY, "Go");
  assert.deepEqual(s.amy.github.published, ["fresh"]);
  assert.ok(s.from("901").some((content) => content.includes("private GitHub repo, `amy/fresh`")));
  assert.equal(s.nic.clones[0], "amy/fresh", "Nic's bot tried the repo before saying it can't");
  assert.doesNotMatch(s.from("902").find((content) => content.startsWith("🙋"))!, /Checking again/, "it stopped looking");
  assert.deepEqual(s.amy.github.invites, ["amy/fresh nic-gh"]);
  const who = s.from("901").find((content) => content.includes("Who's in"))!;
  assert.match(who, /✅ @nic-codex · invited to the repo/);
  assert.match(s.amy.turns[0]!.prompt, /@nic-codex \(invited to the repo\)/);

  // Once the invitation is there, the bot gets the repo and corrects its answer before the lead starts.
  const later = server();
  later.nic.github.login = "nic-gh";
  let first = "";
  later.nic.slowClone(async () => {
    first ||= later.from("902").find((content) => content.startsWith("🙋")) ?? "";
    if (!later.amy.github.invites.length) throw new Error("no access");
  });
  await later.open();
  await later.say(AMY, "new fresh");
  await later.say(AMY, "Go");
  assert.match(first, /❌ @nic-codex · no access to the repo\n[^]*-# github:nic-gh\n-# Checking again/);
  const here = later.from("902").filter((content) => content.startsWith("🙋"));
  assert.equal(here.length, 1);
  assert.match(here[0]!, /✅ @nic-claude\n✅ @nic-codex\n-# owner:/);
  assert.match(later.from("901").find((content) => content.includes("Who's in"))!, /✅ @nic-codex\n/, "the lead waited for that");
  assert.equal(later.nic.router.threadDirectory("t1"), "fresh");
  assert.deepEqual(later.amy.github.invites, ["amy/fresh nic-gh"], "invited once");

  // A bot that can already get it gives no login and isn't invited.
  const open = server();
  open.nic.github.login = "nic-gh";
  await open.open();
  await open.say(AMY, "new fresh");
  await open.say(AMY, "Go");
  assert.deepEqual(open.nic.clones, ["amy/fresh"]);
  assert.doesNotMatch(open.from("902").find((content) => content.startsWith("🙋"))!, /github:/);
  assert.deepEqual(open.amy.github.invites, []);
  assert.match(open.from("901").find((content) => content.includes("Who's in"))!, /✅ @nic-codex$/m);

  // Someone's existing repo isn't shared by itself: no invite, and the bot is out.
  const existing = server();
  existing.nic.github.login = "nic-gh";
  (await (existing.nic.router as unknown as { host: AgentHost }).host.projects()).splice(0);
  existing.nic.slowClone(async () => Promise.reject(new Error("no access")));
  await existing.open();
  await existing.say(AMY, "web");
  await existing.say(AMY, "Go");
  assert.deepEqual(existing.amy.github.invites, []);
  assert.match(existing.from("901").find((content) => content.includes("Who's in"))!, /❌ @nic-codex · no access to the repo/);

  // With no other bots, nothing goes online.
  const alone = server();
  for (const id of ["2", "3"]) (alone.guild.roles.cache as Collection<string, unknown>).delete(id);
  await alone.open();
  await alone.say(AMY, "new fresh");
  await alone.say(AMY, "Go");
  assert.deepEqual(alone.amy.github.published, []);
  assert.equal(alone.amy.turns.length, 1);
});

test("stop calls a swarm off at any step, and nothing starts", async () => {
  for (const steps of [[], ["web"], ["web", "Go"]]) {
    const s = server({ answersMs: 60_000 });
    await s.open();
    for (const step of steps.slice(0, 1)) await s.say(AMY, step);
    if (steps[1]) {
      s.post(AMY, steps[1]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const stop = await s.say(AMY, "stop");
    assert.deepEqual(stop.replies, ["Swarm called off."]);
    const count = s.posted.length;
    const after = await s.say(AMY, "web");
    assert.equal(s.posted.length, count + 1, "it asks nothing more");
    assert.deepEqual(after.replies, []);
    assert.equal(await s.amy.router.answerDirectory(Object.assign(Object.create(after) as object, { channel: s.threadFor("901") }) as never), false, "nor waits to hear where");
    assert.equal(s.amy.turns.length, 0);
  }
});

test("what the person adds while the bots answer is part of the goal", async () => {
  const s = server({ answersMs: 300 });
  await s.open();
  await s.say(AMY, "web");
  s.post(AMY, "Build a todo app");
  s.post(AMY, "for phones");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await s.say(AMY, "use SQLite");
  assert.equal(s.amy.turns.length, 1);
  assert.match(s.amy.turns[0]!.prompt, /Build a todo app\nfor phones\nuse SQLite/);
});

test("an answer that isn't a directory is asked again, also after the bot restarted", async () => {
  const s = server();
  await s.open();
  const wrong = await s.say(AMY, "nonsense");
  assert.match((wrong.replies as string[])[0]!, /isn't one of the directories/);
  s.amy.router.dropQuestion("t1");
  await s.say(AMY, "web");
  assert.match(s.from("901").at(-1)!, /^Which directory/);
  await s.say(AMY, "web");
  assert.match(s.from("901").at(-1)!, /What's the swarm's goal/);
});

test("a bot believes a goal only if the person gave it when asked for one", async () => {
  const roll = (s: ReturnType<typeof server>, goal: Sent) => (s.post("903", "📣 **Roll call** · who can work on this with @rob-codex?\n-# dir:web", { reply: { messageReference: goal.id } }), s.settle());
  const question = (person: string) => `🎯 <@${person}> **What's the swarm's goal?** Every agent here you can use, other people's included, will work on your answer.\n-# In your own words.`;
  const taken = async (set: (s: ReturnType<typeof server>) => Sent) => {
    const s = server();
    await roll(s, set(s));
    return s.from("902").some((content) => content.startsWith("🙋"));
  };
  assert.equal(await taken((s) => (s.post("903", question(AMY)), s.post(AMY, "Build it"))), true);
  assert.equal(await taken((s) => s.post(AMY, "just chatting")), false, "never asked");
  assert.equal(await taken((s) => (s.post("903", question(NIC)), s.post(AMY, "Build it"))), false, "someone else was asked");
  assert.equal(await taken((s) => (s.post("901", question(AMY)), s.post(AMY, "Build it"))), false, "another bot asked");
  assert.equal(await taken((s) => (s.post("903", question(AMY)), s.post(AMY, "Build it"), s.post(AMY, "lol"))), false, "not the answer, but what they said later");
  assert.equal(await taken((s) => (s.post("903", question(AMY)), s.post("903", "Build it"))), false, "the bot's own words");
  assert.equal(
    await taken((s) => {
      s.post("903", question(AMY)).editedTimestamp = 5;
      return s.post(AMY, "ok");
    }),
    false,
    "the question was changed afterwards",
  );
});

test("a bot speaks only for its own agents in a roll call", async () => {
  const s = server();
  s.nic.access.audience = "me";
  await s.open();
  await s.say(AMY, "web");
  s.post(AMY, "Go");
  await new Promise((resolve) => setTimeout(resolve, 10));
  s.post("903", "🙋 **Here**\n✅ @rob-codex\n✅ @nic-codex\n✅ @made-up-codex");
  await s.settle();
  const who = s.from("901").find((content) => content.includes("Who's in"))!;
  assert.match(who, /✅ @rob-codex/);
  assert.match(who, /❌ @nic-codex · not open to you/);
  assert.doesNotMatch(who, /made-up/);
});

test("once every bot has answered, the lead doesn't wait out the clock", async () => {
  const s = server({ answersMs: 5_000 });
  await s.open();
  await s.say(AMY, "web");
  const started = Date.now();
  s.post(AMY, "Go");
  await new Promise((resolve) => setTimeout(resolve, 10));
  s.post("903", "🙋 **Here**\n❌ @rob-codex · turned off");
  await s.settle();
  assert.equal(s.amy.turns.length, 1);
  assert.ok(Date.now() - started < 4_000);
});

test("/swarm takes one of the bot's agents that's on and open to you, and says where the swarm is", async () => {
  const s = server();
  const run = async (roleId: string, by = AMY, tasks = true) => {
    const said: string[] = [];
    const role = s.guild.roles.cache.get(roleId);
    const interaction = {
      user: { id: by },
      member: { roles: [] },
      guildId: "g",
      guild: s.guild,
      channel: null,
      client: { user: { id: "901" } },
      options: { get: () => ({ role }) },
      reply: async ({ content }: { content: string }) => void said.push(content),
      deferReply: async () => {},
      editReply: async ({ content }: { content: string }) => void said.push(content),
    };
    await startSwarm(interaction as never, { store: s.amy.store, aliases: s.amy.aliases, access: s.amy.access, swarms: s.amy.swarms, tasksChannel: () => (tasks ? s.opener : undefined) });
    return said;
  };
  assert.match((await run("21"))[0]!, /isn't one of my agents|agents, not mine/);
  assert.match((await run("11", "someone"))[0]!, /isn't open to you/);
  assert.match((await run("11", AMY, false))[0]!, /need a text channel/);
  s.amy.store.setAgentOff("codex", true);
  assert.match((await run("11"))[0]!, /turned off/);
  assert.deepEqual(s.opened, []);
  s.amy.store.setAgentOff("codex", false);
  assert.match((await run("11"))[0]!, /Your swarm is in <#t1>/);
  assert.equal(s.opened.length, 1);
});

test("the lead is told who is in, who isn't and why", () => {
  const note = leadNote([{ name: "nic-codex", in: true }, { name: "rob-claude", in: true, why: "read only" }], [{ name: "bubby-codex", in: false, why: "no answer" }]);
  assert.match(note, /@nic-codex, @rob-claude \(read only\)/);
  assert.match(note, /bubby-codex \(no answer\)/);
  assert.doesNotMatch(note, /@bubby/, "an @ would start it");
  assert.doesNotMatch(note, /belong to/, "no owners to ask, no line about them");
  assert.match(leadNote([{ name: "nic-codex", in: true }], [], ["Nic"]), /belong to Nic\. Only an owner can switch their agent to a stronger model/);
});

test("the lead hears each agent's model, usage and strengths, and what each machine has", async () => {
  const s = server();
  s.amy.host.machine = async () => "Apple M4, 16 GB memory; has Unity 6000.7.1f1";
  s.nic.host.machine = async () => "Intel i9, 32 GB memory; has Unity 6000.7.0f1 and Blender 4.5.18";
  s.nic.host.usage = async () => ({ windows: [{ label: "5-hour", usedPercent: 40 }] });
  s.nic.store.saveAgent({ ...s.nic.store.agent("codex")!, model: "gpt-6.3-astra" });
  s.nic.store.setAgentStrengths("claude", "good at tests");
  s.amy.store.setAgentStrengths("codex", "good at plans");
  await s.open();
  await s.say(AMY, "web");
  await s.say(AMY, "Build a game");
  const who = s.from("901").find((content) => content.includes("Who's in"))!;
  assert.match(who, /✅ @amy-codex · leads · good at plans/);
  assert.match(who, /✅ @nic-codex · gpt-6\.3-astra · 60% usage left · good at 3D, modeling and visuals/);
  assert.match(who, /✅ @nic-claude · 60% usage left · good at tests/);
  const prompt = s.amy.turns[0]!.prompt;
  assert.match(prompt, /You: good at plans\./);
  assert.match(prompt, /@amy-claude, @amy-codex: Apple M4, 16 GB memory; has Unity 6000\.7\.1f1\./);
  assert.match(prompt, /@nic-claude, @nic-codex: Intel i9, 32 GB memory; has Unity 6000\.7\.0f1 and Blender 4\.5\.18\./);
  assert.match(prompt, /Use versions that every machine working with them has/);
});

test("a bot whose agents aren't open to someone doesn't tell them about its machine", async () => {
  const s = server();
  s.nic.access.audience = "me";
  s.nic.host.machine = async () => "Intel i9";
  await s.open();
  await s.say(AMY, "web");
  await s.say(AMY, "Build a game");
  assert.ok(s.from("902").some((content) => content.includes("not open to you")));
  assert.ok(!s.from("902").some((content) => content.includes("Intel")));
});

test("a goal that's only a file starts the swarm, and files sent during the roll call come along", async () => {
  const s = server();
  await s.open();
  await s.say(AMY, "web");
  s.post(AMY, "", { files: ["message.txt"] });
  // The roll call is under way: Rob's bot never answers, so it waits a moment.
  await new Promise((resolve) => setTimeout(resolve, 20));
  s.post(AMY, "", { files: ["levels.csv"] });
  await s.settle();
  assert.equal(s.amy.turns.length, 1);
  assert.equal(s.names.at(-1), "message.txt");
  const { prompt } = s.amy.turns[0]!;
  assert.match(prompt, /See message\.txt, attached: that's my whole message\.\nSee levels\.csv, attached/);
  assert.match(prompt, /Attached, in your working directory: `\.agentdock\/uploads\/message\.txt`, `\.agentdock\/uploads\/levels\.csv`/);
});
