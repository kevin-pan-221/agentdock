import assert from "node:assert/strict";
import { test } from "node:test";
import type { Interaction, Message, TextChannel } from "discord.js";
import { Access } from "../src/access.js";
import type { Provider, TurnResult } from "../src/agents/types.js";
import { Prompts } from "../src/discord/prompts.js";
import type { Voices } from "../src/discord/voices.js";
import type { AgentHost, HostTurn } from "../src/hosts/types.js";
import { autoApproves, describeStep, mentionedPeople, noticeFor, Router } from "../src/router.js";
import { Store, type Agent } from "../src/store.js";

const amysCodex: Agent = { id: "d1:codex", deviceId: "d1", ownerId: "amy", provider: "codex", name: "amy's Codex", roleId: "r1", shared: false, usersRoleId: null, permission: "ask", model: null };

function harness(projects: string[], options: { online?: boolean } = {}) {
  const store = new Store(":memory:");
  store.saveAgent(amysCodex);
  const turns: (HostTurn & { provider: Provider })[] = [];
  /** What the agent says on its next turns; "on it" once these run out. */
  const says: string[] = [];
  const finishers: ((result: TurnResult) => void)[] = [];
  const host: AgentHost = {
    online: options.online ?? true,
    projects: async () => projects,
    models: async () => [{ value: "gpt-6", label: "GPT-6" }],
    createProject: async (name: string) => {
      if (projects.includes(name)) throw new Error("already there");
      projects.push(name);
      return name;
    },
    usage: async () => ({ windows: [{ label: "5-hour", usedPercent: 42 }] }),
    runTurn: (provider, turn) => {
      turns.push({ ...turn, provider });
      turn.handlers.onText(says.shift() ?? "on it");
      return new Promise((resolve) => finishers.push(resolve));
    },
  };
  const replies: string[] = [];
  const voiced: string[] = [];
  const voices = { sink: async () => ({ send: async (content: string) => (voiced.push(content), { edit: async () => {} }) }) } as unknown as Voices;
  const router = new Router(store, (id) => (id === "d1" ? host : undefined), new Prompts(), new Access(() => "kevin", () => "role"), voices);

  const history = new Map<string, unknown>([
    ["100", { id: "100", content: "the login page 500s", cleanContent: "the login page 500s", author: { displayName: "Kevin" }, createdTimestamp: 1 }],
    ["101", { id: "101", content: "Fixed it, see auth.ts", cleanContent: "Fixed it, see auth.ts", webhookId: "w", author: { username: "kevin.pan's Claude", displayName: "kevin.pan's Claude" }, createdTimestamp: 2 }],
  ]);
  const sent: { content: string }[] = [];
  const thread = {
    id: "thread1",
    name: "New task",
    parent: null,
    parentId: "tasks",
    isThread: () => true,
    guild: {
      members: {
        fetch: async (id: string) => ({ displayName: id === "amy" ? "Amy" : "Bob", user: { username: id }, roles: ["role"] }),
        // One other person in the server, found only by searching.
        search: async ({ query }: { query: string }) =>
          new Map(query.toLowerCase() === "bubby" ? [["555", { id: "555", displayName: "Bubby", user: { username: "bubby", bot: false } }]] : []),
      },
    },
    lastMessageId: "500",
    messages: { fetch: async () => history },
    send: async (message: { content: string }) => (sent.push(message), { id: "picker" }),
    setName: async (name: string) => void (thread.name = name),
    sendTyping: async () => {},
    members: { add: async () => {} },
  };
  const opened: string[] = [];
  const tasks = {
    id: "tasks",
    threads: {
      create: async ({ name }: { name: string }) => {
        opened.push(name);
        thread.name = name;
        return thread;
      },
    },
  } as unknown as TextChannel;
  const general = { id: "general", isThread: () => false };
  let nextId = 200;
  const ping = async (userId: string, text: string, roles = ["role"], channel: unknown = thread) => {
    const message = {
      id: String(nextId++),
      url: "https://discord.com/channels/g/general/1",
      author: { id: userId },
      member: { roles },
      channel,
      reply: async ({ content }: { content: string }) => void replies.push(content),
      react: async () => {},
    } as unknown as Message;
    await router.handle(message, [store.agent(amysCodex.id)!], text, tasks);
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { store, router, turns, finishers, replies, voiced, sent, thread, ping, settle, opened, general, says };
}

test("a ping runs the agent in its only project, with the thread so far as context", async () => {
  const h = harness(["api"]);
  await h.ping("amy", "can you double-check that fix?");
  await h.settle();
  assert.equal(h.turns.length, 1);
  assert.equal(h.turns[0]?.project, "api");
  assert.equal(h.turns[0]?.provider, "codex");
  assert.match(h.turns[0]!.prompt, /Kevin: the login page 500s\nkevin\.pan's Claude: Fixed it, see auth\.ts/);
  assert.match(h.turns[0]!.prompt, /Amy \(on Discord\): can you double-check that fix\?$/);
  assert.match(h.turns[0]!.prompt, /^\[AgentDock: you are "amy's Codex", and your replies are posted in a Discord thread\./, "new sessions get the briefing");
  assert.equal(h.thread.name, "can you double-check that fix?");
  assert.equal(h.store.session("thread1", amysCodex.id)?.status, "working");

  // Pinged again while busy: it waits, then both go in together.
  await h.ping("amy", "and add a test");
  await h.ping("amy", "and update the docs");
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  await h.settle();
  assert.equal(h.turns.length, 2);
  assert.match(h.turns[1]!.prompt, /and add a test\n\nand update the docs$/);
  assert.equal(h.turns[1]?.sessionId, "s1");
  assert.match(h.voiced.join("\n"), /on it/);
  assert.match(h.voiced.join("\n"), /-# in api · \d+s · ping <@&r1> to continue/);
});

test("someone else can't ping an agent until its owner shares it", async () => {
  const h = harness(["api"]);
  await h.ping("bob", "run the migrations");
  assert.equal(h.turns.length, 0);
  assert.match(h.replies[0] ?? "", /isn't shared/);

  h.store.saveAgent({ ...amysCodex, usersRoleId: "amys-users" });
  await h.ping("bob", "run the migrations", ["role", "amys-users"]);
  await h.settle();
  assert.equal(h.turns.length, 1, "shared with Bob through the agent's users role");
});

test("an offline agent says so instead of staying silent", async () => {
  const h = harness(["api"], { online: false });
  await h.ping("amy", "hello?");
  assert.match(h.replies[0] ?? "", /offline/);
  assert.equal(h.turns.length, 0);
});

test("with several projects, the agent asks which one and starts once it's picked", async () => {
  const h = harness(["api", "web"]);
  await h.ping("amy", "tidy the styles");
  assert.equal(h.turns.length, 0);
  assert.match(h.sent[0]?.content ?? "", /Which directory should \*\*amy's Codex\*\* work in/);

  const pick = (userId: string) => {
    const replies: string[] = [];
    const interaction = {
      isStringSelectMenu: () => true,
      isModalSubmit: () => false,
      customId: `pick:${amysCodex.id}`,
      channelId: "thread1",
      channel: h.thread,
      user: { id: userId },
      values: ["web"],
      update: async () => {},
      reply: async ({ content }: { content: string }) => void replies.push(content),
    } as unknown as Interaction;
    return { interaction, replies };
  };
  const bob = pick("bob");
  await h.router.handlePicker(bob.interaction);
  assert.match(bob.replies[0] ?? "", /Only/);

  await h.router.handlePicker(pick("amy").interaction);
  await h.settle();
  assert.equal(h.turns[0]?.project, "web");
  assert.equal(h.store.session("thread1", amysCodex.id)?.project, "web");
});

test("a ping outside #tasks opens a #tasks post for it and links there", async () => {
  const h = harness(["api"]);
  await h.ping("amy", "Fix the flaky login test\nit fails on CI", ["role"], h.general);
  await h.settle();
  assert.deepEqual(h.opened, ["Fix the flaky login test"]);
  assert.match(h.sent[0]?.content ?? "", /<@amy> asked in .*:\nFix the flaky login test/);
  assert.match(h.replies[0] ?? "", /^Started in /);
  assert.equal(h.turns[0]?.project, "api");
});

test("a ping outside #tasks that can't run doesn't open a post", async () => {
  const h = harness(["api"]);
  await h.ping("bob", "run the migrations", ["role"], h.general);
  assert.deepEqual(h.opened, []);
  assert.match(h.replies[0] ?? "", /isn't shared/);
});

test("a project picked after a restart is saved, and the agent asks to be pinged again", async () => {
  const h = harness(["api", "web"]);
  h.store.createThread({ threadId: "thread1", ownerId: "amy" });
  const updates: { content: string }[] = [];
  const interaction = {
    isStringSelectMenu: () => true,
      isModalSubmit: () => false,
    customId: `pick:${amysCodex.id}`,
    channelId: "thread1",
    channel: h.thread,
    user: { id: "amy" },
    values: ["web"],
    update: async (options: { content: string }) => void updates.push(options),
    reply: async () => assert.fail("should accept the pick"),
  } as unknown as Interaction;
  await h.router.handlePicker(interaction);
  assert.equal(h.store.session("thread1", amysCodex.id)?.project, "web");
  assert.match(updates[0]?.content ?? "", /will work in `web`\. Ping <@&r1> with your request to start\./);
  assert.equal(h.turns.length, 0);

  await h.ping("amy", "now do it");
  await h.settle();
  assert.equal(h.turns[0]?.project, "web", "no second question");
});

test("/directory moves an agent to another project with a fresh session, keeping the thread as context", async () => {
  const h = harness(["api", "web"]);
  h.store.createThread({ threadId: "thread1", ownerId: "amy" });
  h.store.saveSession({ threadId: "thread1", agentId: amysCodex.id, project: "api", sessionId: "s1", status: "done", seenMessageId: "150" });

  const bobs = await h.router.projectPicker("thread1", amysCodex, "bob");
  assert.match(bobs.content, /Only <@amy>/);
  const picker = await h.router.projectPicker("thread1", amysCodex, "amy");
  assert.match(picker.content, /Now: `api`/);
  assert.equal(picker.components?.length, 1);

  const interaction = {
    isStringSelectMenu: () => true,
      isModalSubmit: () => false,
    customId: `pick:${amysCodex.id}`,
    channelId: "thread1",
    channel: h.thread,
    user: { id: "amy" },
    values: ["web"],
    update: async () => {},
    reply: async () => assert.fail("should accept the pick"),
  } as unknown as Interaction;
  await h.router.handlePicker(interaction);
  assert.deepEqual(h.store.session("thread1", amysCodex.id), {
    threadId: "thread1", agentId: amysCodex.id, project: "web", sessionId: null, status: "done", seenMessageId: null,
  });
  assert.match(h.sent.at(-1)?.content ?? "", /moved from `api` to `web`/);

  await h.ping("amy", "carry on here");
  await h.settle();
  assert.equal(h.turns[0]?.project, "web");
  assert.equal(h.turns[0]?.sessionId, null);
  assert.match(h.turns[0]!.prompt, /Kevin: the login page 500s/, "the whole thread comes along as context");
});

test("permission levels: full lets everything through, edits only file changes", () => {
  assert.equal(autoApproves("ask", { kind: "edit" }), false);
  assert.equal(autoApproves("edits", { kind: "edit" }), true);
  assert.equal(autoApproves("edits", { kind: "command" }), false);
  assert.equal(autoApproves("edits", {}), false);
  assert.equal(autoApproves("full", { kind: "command" }), true);
});

test("full access skips approvals for the owner's pings but not for people it's shared with", async () => {
  const h = harness(["api"]);
  h.store.saveAgent({ ...amysCodex, permission: "full", shared: true });
  await h.ping("amy", "run the tests");
  await h.settle();
  const signal = new AbortController().signal;
  assert.equal(await h.turns[0]!.handlers.approve({ title: "Run a command", kind: "command", detail: "npm test" }, signal), "allow");
  assert.equal(h.sent.length, 0, "no approval prompt for the owner");

  await h.ping("bob", "and deploy", ["role"]);
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  await h.settle();
  void h.turns.at(-1)!.handlers.approve({ title: "Run a command", kind: "command", detail: "./deploy.sh" }, signal);
  await h.settle();
  const card = h.sent.at(-1) as unknown as { content: string; embeds: { data: { title?: string; description?: string } }[] };
  assert.equal(card.content, "<@amy>", "Bob's request still asks Amy");
  assert.equal(card.embeds[0]?.data.title, "Approval needed");
  assert.match(card.embeds[0]?.data.description ?? "", /amy's Codex\*\* wants to: \*\*Run a command/);
});

test("an agent's model goes with each turn and shows in the footer", async () => {
  const h = harness(["api"]);
  h.store.saveAgent({ ...amysCodex, model: "gpt-6" });
  await h.ping("amy", "go");
  await h.settle();
  assert.equal(h.turns[0]?.model, "gpt-6");
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  assert.match(h.voiced.join("\n"), /-# in api · gpt-6 · /);
});

test("an agent's status shows where it runs, its settings, and what it's working on", async () => {
  const h = harness(["api"]);
  h.store.saveAgent({ ...amysCodex, model: "gpt-6", permission: "full", shared: true });
  h.store.saveSession({ threadId: "999", agentId: amysCodex.id, project: "web", sessionId: "s0", status: "done", seenMessageId: null });
  await h.ping("amy", "go");
  await h.settle();
  const status = h.router.agentStatus(h.store.agent(amysCodex.id)!, "amy-laptop");
  assert.match(status, /^\*\*amy's Codex\*\* · Codex · <@amy>'s/);
  assert.match(status, /🟢 Online on amy-laptop/);
  assert.match(status, /Model: `gpt-6` · never asks · shared with everyone/);
  assert.match(status, /\*\*Working now\*\*\n- <#thread1> · working in `api`/);
  assert.match(status, /\*\*Recent threads\*\*\n- <#999> · `web` · done/);
});

test("New directory asks for a name, creates it on the agent's machine, and starts there", async () => {
  const h = harness(["api", "web"]);
  await h.ping("amy", "start a fresh app");
  assert.match(h.sent[0]?.content ?? "", /Which directory should/);
  const shown: unknown[] = [];
  const menu = {
    isStringSelectMenu: () => true,
    isModalSubmit: () => false,
    customId: `pick:${amysCodex.id}`,
    channelId: "thread1",
    channel: h.thread,
    user: { id: "amy" },
    values: ["agentdock:new-directory"],
    showModal: async (form: unknown) => void shown.push(form),
  } as unknown as Interaction;
  await h.router.handlePicker(menu);
  assert.equal(shown.length, 1, "the name form opens");
  assert.equal(h.turns.length, 0);

  const edits: { content: string }[] = [];
  const form = (name: string) =>
    ({
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      customId: `newdir:${amysCodex.id}`,
      channelId: "thread1",
      channel: h.thread,
      user: { id: "amy" },
      fields: { getTextInputValue: () => name },
      deferUpdate: async () => {},
      editReply: async (options: { content: string }) => void edits.push(options),
      followUp: async (options: { content: string }) => void edits.push(options),
    }) as unknown as Interaction;
  await h.router.handlePicker(form("api"));
  assert.match(edits[0]?.content ?? "", /Couldn't create `api`: already there/);

  await h.router.handlePicker(form("fresh-app"));
  await h.settle();
  assert.match(edits[1]?.content ?? "", /will work in a new directory, `fresh-app`/);
  assert.equal(h.turns[0]?.project, "fresh-app");
  assert.match(h.turns[0]!.prompt, /start a fresh app$/);
});

test("'stop' and 'status' are answered by AgentDock while the agent works", async () => {
  const h = harness(["api"]);
  await h.ping("amy", "build the thing");
  await h.settle();
  h.turns[0]!.handlers.onActivity("Running `npm test`");
  await h.ping("amy", "what are you doing?");
  assert.match(h.replies.at(-1) ?? "", /amy's Codex\*\* is working in <#thread1> · \d+s · 1 step · running tests/);
  assert.equal(h.turns.length, 1, "not queued for the agent");

  await h.ping("bob", "stop", ["role"]);
  assert.match(h.replies.at(-1) ?? "", /isn't shared|isn't working on anything you can stop/);
  await h.ping("amy", "stop");
  assert.match(h.replies.at(-1) ?? "", /Stopping \*\*amy's Codex\*\*/);
  assert.equal(h.turns[0]!.signal.aborted, true);
});

test("'status' while idle goes to the agent itself", async () => {
  const h = harness(["api"]);
  await h.ping("amy", "status");
  await h.settle();
  assert.match(h.turns[0]?.prompt ?? "", /status$/);
});

test("'work in' and 'new directory' change the directory for the thread", async () => {
  const h = harness(["api", "web"]);
  h.store.createThread({ threadId: "thread1", ownerId: "amy" });
  await h.ping("amy", "work in nowhere");
  assert.match(h.replies.at(-1) ?? "", /There's no `nowhere`.*new directory nowhere/);
  await h.ping("amy", "work in WEB");
  assert.match(h.replies.at(-1) ?? "", /will work in `web` here/);
  assert.equal(h.store.session("thread1", amysCodex.id)?.project, "web");
  await h.ping("amy", "new directory fresh");
  assert.match(h.replies.at(-1) ?? "", /a new directory, `fresh`/);
  assert.equal(h.store.session("thread1", amysCodex.id)?.project, "fresh");
  assert.equal(h.turns.length, 0, "none of that reached the agent");
});

test("a new thread carries on in the agent's last directory and says so", async () => {
  const h = harness(["api", "web"]);
  h.store.saveSession({ threadId: "900", agentId: amysCodex.id, project: "web", sessionId: "old", status: "done", seenMessageId: null });
  await h.ping("amy", "next task");
  await h.settle();
  assert.equal(h.sent.length, 0, "no picker");
  assert.equal(h.turns[0]?.project, "web");
  assert.equal(h.turns[0]?.sessionId, null, "a new thread still gets a fresh session");
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  assert.match(h.voiced.join("\n"), /In `web`, where amy's Codex worked last\. Say "<@&r1> work in …" to switch\./);
});

test("an agent that mentions another hands it the reply, up to the hand-off limit", async () => {
  const h = harness(["api"]);
  const bubby: Agent = { ...amysCodex, id: "d1:claude", provider: "claude", name: "bubby", roleId: "r2" };
  h.store.saveAgent(bubby);
  h.says.push(
    "Found hardcoded keys in server/config.js. @bubby can you rotate them?",
    "@amy's Codex your turn",
    "@bubby your turn",
    "@amy's Codex your turn",
  );
  await h.ping("amy", "audit the repo");
  await h.settle();
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  await h.settle();
  assert.equal(h.turns.length, 2);
  assert.equal(h.turns[1]?.provider, "claude");
  assert.match(h.turns[1]!.prompt, /amy's Codex \(another agent in this thread\) wrote this and mentioned you:\nFound hardcoded keys/);
  assert.match(h.voiced.join("\n"), /<@&r2> can you rotate them/, "the mention renders as a real one");

  // Two agents mentioning each other stop after the limit.
  for (let index = 1; index <= 4; index++) {
    h.finishers[index]?.({ status: "completed", sessionId: "s" });
    await h.settle();
    await h.settle();
  }
  assert.equal(h.turns.length, 4, "three hand-offs in a row, then it waits for a person");
  assert.match(h.sent.at(-1)?.content ?? "", /handed off 3 times in a row/);
});

test("a finished reply pings the people it mentions, and the asker after a long task", () => {
  const base = { agentName: "bub", askedBy: "kevin", took: "12m 4s", mentioned: [] as string[] };
  assert.equal(noticeFor({ ...base, tookMs: 30_000, status: "completed" }), undefined, "quick replies stay quiet");
  assert.deepEqual(noticeFor({ ...base, tookMs: 30_000, status: "completed", mentioned: ["amy"] }), {
    content: "-# <@amy>, **bub** mentioned you above.",
    users: ["amy"],
  });
  assert.deepEqual(noticeFor({ ...base, tookMs: 724_000, status: "completed", mentioned: ["kevin", "amy"] }), {
    content: "-# <@kevin>, **bub** is done (12m 4s). It also mentioned <@amy>.",
    users: ["kevin", "amy"],
  });
  assert.match(noticeFor({ ...base, tookMs: 724_000, status: "failed" })?.content ?? "", /stopped with an error \(12m 4s\)/);
  assert.equal(noticeFor({ ...base, tookMs: 724_000, status: "interrupted" }), undefined, "you stopped it, you know");
});

test("only people the agent may mention count, by name or by mention", () => {
  const real = [{ name: "Amy", mention: "<@111>" }, { name: "kevin.pan", mention: "<@222>" }, { name: "bubby", mention: "<@&333>" }];
  assert.deepEqual(mentionedPeople("thanks @amy, cc <@222> and @bubby; @everyone", real), ["111", "222"]);
});

test("the mention ping is a new message after the reply", async () => {
  const h = harness(["api"]);
  h.says.push("Done, @Amy. Keys rotated.");
  await h.ping("amy", "rotate the keys");
  await h.settle();
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  const notice = h.sent.at(-1) as unknown as { content: string; allowedMentions: { users?: string[] } } | undefined;
  assert.equal(notice?.content, "-# <@amy>, **amy's Codex** mentioned you above.");
  assert.deepEqual(notice?.allowedMentions.users, ["amy"]);
});

test("an agent can mention anyone in the server, and they get pinged", async () => {
  const h = harness(["api"]);
  h.says.push("@bubby the keys in config.js are exposed; @nobody-here can ignore this.");
  await h.ping("amy", "tell bubby about the keys");
  await h.settle();
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  await h.settle();
  assert.match(h.voiced.join("\n"), /<@555> the keys in config\.js are exposed; @nobody-here can ignore this\./);
  const notice = h.sent.at(-1) as unknown as { content: string; allowedMentions: { users?: string[] } } | undefined;
  assert.equal(notice?.content, "-# <@555>, **amy's Codex** mentioned you above.");
  assert.deepEqual(notice?.allowedMentions.users, ["555"]);
});

test("raw <@name> mentions written by an agent are resolved too", async () => {
  const h = harness(["api"]);
  h.says.push("<@bubby>\n\nSecurity report: rotate the key.");
  await h.ping("amy", "ping bubby again");
  await h.settle();
  h.finishers[0]!({ status: "completed", sessionId: "s1" });
  await h.settle();
  await h.settle();
  assert.match(h.voiced.join("\n"), /^<@555>\n\nSecurity report/m);
  assert.equal((h.sent.at(-1) as unknown as { content: string }).content, "-# <@555>, **amy's Codex** mentioned you above.");
});

test("steps are described in plain words, without commands or paths", () => {
  assert.equal(describeStep("Running `npm test`"), "running tests");
  assert.equal(describeStep("git status && ls -la"), "working with git");
  assert.equal(describeStep("sqlite3 /Users/kevinpan/.agentdock/antigravity/conversations/7f.db"), "running a command");
  assert.equal(describeStep("view_file"), "reading files");
  assert.equal(describeStep("Read `src/a.ts`"), "reading files");
  assert.equal(describeStep("Edit `src/a.ts`"), "editing files");
  assert.equal(describeStep("Grep `TODO`"), "looking through the code");
  assert.equal(describeStep("Searching the web"), "looking something up online");
});
