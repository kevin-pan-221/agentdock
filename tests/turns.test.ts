import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ForumChannel, type Message } from "discord.js";
import { formatDuration } from "../src/router.js";
import { registerSecret } from "../src/secrets.js";
import { SCREENSHOTS_SETTING } from "../src/store.js";
import { stopTurn } from "../src/discord/commands.js";
import { harness, type Card } from "./harness.js";

/** Amy's Codex and Claude, asked by anyone in any thread. Bob may use them; they aren't his. */
function setup(projects = ["api"], options: Parameters<typeof harness>[1] = {}) {
  const h = harness(projects, options);
  h.store.saveAgent({ id: "claude", ownerId: "amy", provider: "claude", name: "Claude", model: null });
  const threads = new Map<string, unknown>([["thread1", h.thread]]);
  const thread = (id: string) => threads.get(id) ?? threads.set(id, { ...h.thread, id }).get(id);
  let next = 3000;
  const ask = async (agent: string, text: string, { in: id = "thread1", by = "amy" } = {}) => {
    const channel = thread(id);
    const message = { id: String(next++), author: { id: by }, member: { roles: ["role"] }, channel, mentions: { users: new Map() }, reply: async ({ content }: { content: string }) => void h.replies.push(content), react: async () => {}, reactions: { cache: new Map() } } as unknown as Message;
    await h.router.handle(message, h.store.agent(agent)!, text, { id: by, member: { roles: ["role"] } as never }, async () => channel as never);
    await h.settle();
  };
  /** Ends a turn, the latest unless told which. */
  const end = async (status: "completed" | "interrupted" | "failed", error?: string, turn = h.finishers.length - 1) => {
    h.finishers[turn]!({ status, sessionId: "s", ...(error ? { error } : {}) });
    await h.settle();
  };
  const cards = () => (h.sent as { embeds?: Card[] }[]).flatMap((message) => message.embeds ?? []).map((card) => card.data.title);
  const notes = () => h.sent.map((message) => message.content ?? "").join("\n");
  return { ...h, ask, end, cards, notes, thread };
}

test("a turn that fails says why in the thread, without secrets, and shows as failed", async () => {
  registerSecret("made-up-token-abcdef123456");
  const t = setup();
  await t.ask("codex", "go");
  await t.end("failed", "bad key made-up-token-abcdef123456");
  assert.match(t.notes(), /\*\*amy's Codex couldn't finish:\*\* bad key /);
  assert.doesNotMatch(t.notes(), /made-up-token/);
  assert.equal(t.cards().at(-1), "Couldn't finish");
  assert.equal(t.store.session("thread1", "codex")?.status, "failed");
  assert.deepEqual(t.router.busyIn(t.store.agent("codex")!), [], "free for the next request");
});

test("a stopped turn posts what it had, shows as stopped, and posts nothing that comes after", async () => {
  const t = setup();
  t.says.push("Half the work");
  await t.ask("codex", "go");
  await t.ask("codex", "stop");
  await t.end("interrupted");
  assert.match(t.voiced.join("\n"), /Half the work/);
  assert.equal(t.cards().at(-1), "Stopped");
  assert.equal(t.store.session("thread1", "codex")?.status, "stopped");
  const before = t.voiced.length;
  t.turns[0]!.handlers.onText("too late\n\n");
  t.turns[0]!.handlers.onActivity("Running rm");
  await t.settle();
  assert.equal(t.voiced.length, before);
  assert.equal(await t.turns[0]!.handlers.approve({ title: "Run", kind: "command", detail: "rm" }, new AbortController().signal), "deny", "nor may it do anything");
});

test("whoever asked is pinged when a long turn ends, and not for a short one or an agent's hand-off", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const t = setup();
    await t.ask("codex", "quick one");
    await t.end("completed");
    assert.doesNotMatch(t.voiced.join("\n"), /<@amy>/);
    await t.ask("codex", "big one");
    mock.timers.tick(10 * 60_000);
    await t.end("completed");
    assert.match(t.voiced.join("\n"), /-# <@amy> done$/m);
    const before = t.voiced.length;
    t.says.push("Built it. @Claude review it");
    await t.ask("codex", "bigger one");
    mock.timers.tick(10 * 60_000);
    await t.end("completed");
    mock.timers.tick(10 * 60_000);
    await t.end("completed");
    assert.doesNotMatch(t.voiced.slice(before).join("\n"), /<@amy>/, "not while the work goes on");
    await t.end("completed");
    assert.deepEqual(t.voiced.slice(before).filter((said) => said.includes("<@amy>")), ["-# <@amy> **amy's Codex** is done here, and so is everyone it handed work to."]);
    await t.ask("claude", "another");
    mock.timers.tick(10 * 60_000);
    await t.end("failed", "out of usage");
    assert.match(t.notes(), /<@amy> \*\*Claude couldn't finish:\*\* out of usage/);
  } finally {
    mock.timers.reset();
  }
});

test("an agent whose session broke goes again in a new one, once, with the thread so far", async () => {
  const error = '{"type":"error","error":{"message":"input_image image_url must be valid base64","type":"invalid_request_error"},"status":400}';
  const t = setup(["api"], { recordSent: true });
  t.says.push("Built the cages");
  await t.ask("codex", "build the cages");
  await t.end("completed");
  const breaks = async () => {
    t.finishers.at(-1)!({ status: "failed", sessionId: "s", error, broken: true });
    await t.settle();
  };
  t.says.push("", "Restyled them");
  await t.ask("codex", "now make them prettier");
  assert.equal(t.turns[1]!.sessionId, "s");
  assert.doesNotMatch(t.turns[1]!.prompt, /Built the cages/, "its session has that");
  await breaks();
  assert.equal(t.turns.length, 3);
  const { sessionId, prompt } = t.turns[2]!;
  assert.equal(sessionId, null);
  assert.match(prompt, /^\[AgentDock: you're/);
  assert.match(prompt, /Built the cages[^]*now make them prettier[^]*earlier session in this thread was lost/);
  assert.match(t.notes(), /session here broke, so it starts a new one/);
  assert.doesNotMatch(t.notes(), /couldn't finish/);
  await t.end("completed");
  assert.match(t.voiced.join("\n"), /Restyled them/);
  assert.equal(t.store.session("thread1", "codex")?.sessionId, "s");

  // One that had begun isn't run twice, and nor is a new session that breaks too: the next request starts fresh.
  await t.ask("codex", "add doors");
  t.turns[3]!.handlers.onActivity("Running `make`");
  await breaks();
  assert.equal(t.turns.length, 4);
  assert.match(t.notes(), /couldn't finish:[^]*Ask again and it starts a new one/);
  assert.equal(t.store.session("thread1", "codex")?.sessionId, null);
  t.says.push("");
  await t.ask("codex", "add doors again");
  assert.equal(t.turns[4]!.sessionId, null);
  assert.match(t.turns[4]!.prompt, /Restyled them/, "it's given the thread again");
  await breaks();
  assert.equal(t.turns.length, 5, "a new session that breaks isn't tried again");
});

test("the briefing is sent once per session", async () => {
  const t = setup();
  await t.ask("codex", "go");
  await t.end("completed");
  await t.ask("codex", "and the docs");
  assert.match(t.turns[0]!.prompt, /^\[AgentDock: you're/);
  assert.doesNotMatch(t.turns[1]!.prompt, /\[AgentDock: you're/);
});

test("screenshots show only when the owner turned them on", async () => {
  for (const on of [false, true]) {
    const t = setup();
    if (on) t.store.setSetting(SCREENSHOTS_SETTING, "1");
    await t.ask("codex", "go");
    t.turns[0]!.handlers.onImage!({ data: Buffer.from("png"), mediaType: "image/png" });
    await t.end("completed");
    assert.deepEqual(t.uploaded, on ? ["screen.png"] : []);
  }
});

test("while an agent waits on a person its session says so, and goes back to working after", async () => {
  const t = setup();
  t.access.chosenLevel = "ask";
  await t.ask("codex", "go");
  const stop = new AbortController();
  const decided = t.turns[0]!.handlers.approve({ title: "Run a command", kind: "command", detail: "npm test" }, stop.signal);
  await t.settle();
  assert.equal(t.store.session("thread1", "codex")?.status, "waiting");
  stop.abort();
  await decided;
  await t.settle();
  assert.equal(t.store.session("thread1", "codex")?.status, "working");
});

test("stopping an agent in one thread leaves it, and other agents, working elsewhere", async () => {
  const t = setup(["api"]);
  t.access.chosenLevel = "read";
  await t.ask("codex", "one");
  await t.ask("codex", "two", { in: "thread2" });
  await t.ask("claude", "three");
  await t.ask("codex", "stop", { in: "thread2" });
  assert.deepEqual(t.turns.map((turn) => turn.signal.aborted), [false, true, false]);
  assert.deepEqual(t.router.stop("thread1", { id: "carol", member: { roles: [] } as never }), [], "someone who may not use them can't stop them");
  assert.equal(t.router.stop("thread1", { id: "amy", member: { roles: ["role"] } as never }).length, 2, "a plain stop reaches every agent in its thread");
  assert.deepEqual(t.turns.map((turn) => turn.signal.aborted), [true, true, true]);
});

test("an agent stopped while it waits for a directory never starts, and the next in line still does", async () => {
  const t = setup(["api"]);
  for (const [thread, agent] of [["thread1", "codex"], ["thread2", "claude"], ["thread3", "codex"]] as const)
    t.store.saveSession({ threadId: thread, agentId: agent, project: "api", sessionId: "s", status: "done", seenMessageId: null });
  await t.ask("codex", "one");
  await t.ask("claude", "two", { in: "thread2" });
  await t.ask("codex", "three", { in: "thread3" });
  await t.ask("claude", "stop", { in: "thread2" });
  assert.equal(t.store.session("thread2", "claude")?.status, "stopped");
  assert.equal(t.turns.length, 1, "one at a time");
  await t.end("completed", undefined, 0);
  assert.deepEqual(t.turns.map((turn) => turn.prompt.split("\n").at(-1)), ["one", "three"]);
});

test("a person's message starts the agents' count of hand-offs over; another bot's doesn't", async () => {
  const t = setup();
  for (let i = 0; i < 3; i++) t.router.handOff("thread1");
  await t.ask("codex", "go on");
  assert.equal(t.router.handOff("thread1"), 1);
  const bot = { id: "4000", author: { id: "777", bot: true, username: "rob-agents", displayName: "rob-agents" }, channel: t.thread("thread1"), mentions: { users: new Map() }, reply: async () => {}, react: async () => {}, reactions: { cache: new Map() } } as unknown as Message;
  await t.router.handle(bot, t.store.agent("claude")!, "check this", { id: "amy", member: { roles: ["role"] } as never }, async () => t.thread("thread1") as never);
  assert.equal(t.router.handOff("thread1"), 2);
});

test("a helper that fails tells its lead; one that was stopped doesn't, then or later", async () => {
  const t = setup();
  t.says.push("@Claude build the menu");
  await t.ask("codex", "make a game");
  await t.end("completed");
  await t.end("failed", "usage limit reached");
  assert.equal(t.turns[2]?.provider, "codex");
  assert.match(t.turns[2]!.prompt, /handed you this:\nran out: usage limit reached/);

  const stopped = setup();
  stopped.says.push("@Claude build the menu");
  await stopped.ask("codex", "make a game");
  await stopped.end("completed");
  await stopped.end("interrupted");
  assert.equal(stopped.turns.length, 2);
  await stopped.ask("claude", "just the docs");
  await stopped.end("completed");
  assert.equal(stopped.turns.length, 3, "its next work isn't the lead's");
});

test("a very long reply is cut before it's handed over, and a long thread is cut to its end", async () => {
  const t = setup();
  t.says.push(`@Claude ${"a".repeat(9000)}END`);
  await t.ask("codex", "make a game");
  await t.end("completed");
  const prompt = t.turns[1]!.prompt;
  assert.match(prompt, /a{5000}/);
  assert.doesNotMatch(prompt, /aEND/);

  const long = setup();
  for (let id = 1000; id < 1030; id++) long.history.set(String(id), { id: String(id), content: "x", cleanContent: `${id}:${"b".repeat(900)}`, author: { id: "bob", displayName: "Bob" }, createdTimestamp: id });
  await long.ask("codex", "go");
  const background = long.turns[0]!.prompt;
  assert.match(background, /1029:/);
  assert.doesNotMatch(background, /1005:/);
  assert.ok((background.match(/b{900}/g) ?? []).length >= 12);
});

test("a person whose words reached an agent mid-turn isn't quoted to it again", async () => {
  const t = setup();
  await t.ask("codex", "make a game");
  t.turns[0]!.handlers.onActivity("Reading app.ts");
  const told: string[] = [];
  t.turns[0]!.handlers.steerable!(async (text) => (told.push(text), true));
  await t.ask("codex", "make it blue");
  assert.match(told[0]!, /make it blue$/);
  t.history.set("3001", { id: "3001", content: "make it blue", cleanContent: "make it blue", author: { id: "amy", displayName: "Amy" }, createdTimestamp: 3001 });
  await t.end("completed");
  await t.ask("codex", "now sound");
  assert.doesNotMatch(t.turns.at(-1)!.prompt, /make it blue/);
});

test("only whoever opened a thread, or the agents' owner, moves it to another directory", async () => {
  const t = setup(["api", "web"]);
  t.store.createThread({ threadId: "thread1", ownerId: "amy" });
  await t.ask("codex", "new directory fresh", { by: "bob" });
  await t.ask("codex", "switch directory", { by: "bob" });
  assert.equal(t.replies.filter((reply) => /^Only whoever opened this post, or <@amy>, can change/.test(reply)).length, 2);
  assert.equal(t.store.setting("directory:thread1"), undefined);

  t.store.createThread({ threadId: "thread2", ownerId: "bob" });
  await t.ask("codex", "new directory bobs", { in: "thread2", by: "bob" });
  assert.equal(t.store.setting("directory:thread2"), "bobs", "his own thread");
  await t.ask("codex", "new directory amys", { in: "thread2" });
  assert.equal(t.store.setting("directory:thread2"), "amys", "her agents");
});

test("a thread doesn't move while an agent works in it", async () => {
  const t = setup(["api"]);
  await t.ask("claude", "go");
  await t.ask("codex", "new directory fresh");
  assert.match(t.replies.at(-1)!, /^\*\*Claude\*\* is working here; say "<@999> stop" first\./);
  assert.equal(t.store.setting("directory:thread1"), "api");
});

test("the directory question takes an answer only from whoever was asked, or whose thread or agents they are", async () => {
  const t = setup(["api", "web"]);
  await t.ask("codex", "go");
  assert.equal(await t.say("bob", "api"), false);
  assert.equal(t.turns.length, 0);
  assert.equal(await t.say("amy", "api"), true);

  const bobs = setup(["api", "web"]);
  await bobs.ask("codex", "go", { by: "bob" });
  assert.equal(await bobs.say("carol", "web"), false);
  assert.equal(await bobs.say("amy", "web"), true, "they're her agents");
  await bobs.settle();
  assert.equal(bobs.turns[0]?.project, "web");
});

test("the answer in one thread isn't the answer in another", async () => {
  const t = setup(["api", "web"]);
  await t.ask("codex", "one");
  await t.ask("codex", "two", { in: "thread2" });
  assert.equal(await t.say("amy", "api"), true);
  await t.settle();
  assert.deepEqual(t.turns.map((turn) => turn.prompt.split("\n").at(-1)), ["one"]);
});

test("'clone owner/repo' answers the question with a copy of it, and says why when it can't", async () => {
  const t = setup(["api", "web"]);
  await t.ask("codex", "go");
  const clone = t.host.cloneProject;
  t.host.cloneProject = async () => {
    throw new Error("You can't see that repository.");
  };
  assert.equal(await t.say("amy", "clone rob/game"), true);
  assert.equal(t.replies.at(-1), "You can't see that repository.");
  assert.equal(t.turns.length, 0, "still asking");
  t.host.cloneProject = clone;
  assert.equal(await t.say("amy", "clone rob/game"), true);
  await t.settle();
  assert.equal(t.turns[0]?.project, "game");
});

test("a forum post's tag follows its agent, ending on how the turn went", async () => {
  const t = setup();
  const tags: string[][] = [];
  const parent = Object.assign(Object.create(ForumChannel.prototype) as object, { availableTags: ["Working", "Done", "Failed"].map((name) => ({ id: name, name })) });
  Object.assign(t.thread("thread1") as object, { parent, setAppliedTags: async (ids: string[]) => void tags.push(ids) });
  await t.ask("codex", "go");
  assert.deepEqual(tags, [["Working"]]);
  await t.end("completed");
  assert.deepEqual(tags.at(-1), ["Done"]);
  await t.ask("codex", "again");
  await t.end("failed", "no");
  assert.deepEqual(tags.at(-1), ["Failed"]);
});

test("an agent in a worktree that's in use keeps it, however old", async () => {
  const t = setup(["api"], { worktrees: true });
  t.store.saveSession({ threadId: "thread1", agentId: "codex", project: "api", sessionId: null, status: "done", seenMessageId: null });
  await t.ask("codex", "one");
  await t.ask("claude", "two", { in: "thread2" });
  assert.equal(t.turns[1]?.project, "api@thread2");
  const later = Date.now() + 30 * 24 * 60 * 60_000;
  await t.router.cleanWorktrees(later);
  assert.deepEqual(t.removed, []);
  await t.end("completed", undefined, 1);
  await t.router.cleanWorktrees(Date.now());
  assert.deepEqual(t.removed, [], "just used");
  await t.router.cleanWorktrees(later);
  assert.deepEqual(t.removed, ["thread2"]);
});

test("durations read as people say them", () => {
  assert.deepEqual([400, 59_000, 60_000, 125_000, 3_600_000, 5_400_000].map(formatDuration), ["0s", "59s", "1m 0s", "2m 5s", "1h 0m", "1h 30m"]);
});

test("status in a thread is about that thread and that agent", async () => {
  const t = setup();
  t.access.chosenLevel = "read";
  await t.ask("codex", "one");
  await t.ask("codex", "two", { in: "thread2" });
  await t.ask("claude", "three");
  await t.ask("codex", "status");
  const status = t.replies.at(-1)!;
  assert.match(status, /amy's Codex.*<#thread1>/);
  assert.doesNotMatch(status, /thread2|Claude/);
});

test("the model the agent says it's using shows on its card", async () => {
  const t = setup();
  await t.ask("codex", "go");
  t.turns[0]!.handlers.onModel!("made-up-model-9");
  await t.end("completed");
  const last = (t.sent as { embeds?: Card[] }[]).flatMap((message) => message.embeds ?? []).at(-1);
  assert.match(JSON.stringify(last), /made-up-model-9/);
});

test("a card's Stop button stops its own agent's turn, not others or a later one, and only for people who may", async (test) => {
  // Agents asked together can start in the same millisecond.
  let clock = Date.now();
  test.mock.method(Date, "now", () => clock);
  const t = setup();
  const button = (agent: number) =>
    (t.sent as { components?: { toJSON(): { components: { custom_id: string }[] } }[] }[]).filter((message) => message.components?.length)[agent]!.components![0]!.toJSON().components[0]!.custom_id;
  const said: string[] = [];
  const press = async (customId: string, by = "amy", roles = ["role"]) => {
    const interaction = {
      customId,
      channelId: "thread1",
      user: { id: by },
      member: { roles },
      reply: async ({ content, flags }: { content: string; flags?: number }) => void said.push(`${flags ? "only them" : "everyone"}: ${content}`),
      update: async ({ components }: { components: unknown[] }) => void said.push(`${components.length} buttons`),
      followUp: async ({ content }: { content: string }) => void said.push(`everyone: ${content}`),
    };
    await stopTurn(interaction as never, t.router);
    await t.settle();
    return said.splice(0);
  };
  // Read-only work shares the directory, so both run at once.
  t.store.setSetting("level", "read");
  await t.ask("codex", "one");
  await t.ask("claude", "two");
  const [codex, claude] = [button(0), button(1)];
  const refused = await press(codex, "stranger", []);
  assert.equal(refused.length, 1);
  assert.match(refused[0]!, /^only them: I can't stop that/);
  assert.deepEqual(t.turns.map((turn) => turn.signal.aborted), [false, false]);

  assert.deepEqual(await press(codex, "bob"), ["0 buttons", "everyone: Stopping **amy's Codex**… (<@bob>)"], "anyone who may use it may stop it");
  assert.deepEqual(t.turns.map((turn) => turn.signal.aborted), [true, false]);
  await t.end("interrupted", undefined, 0);
  assert.match((await press(codex))[0]!, /^only them: /, "already stopped");

  await t.end("completed", undefined, 1);
  clock += 1000;
  await t.ask("claude", "three");
  assert.match((await press(claude))[0]!, /^only them: /, "an old card's button");
  assert.equal(t.turns[2]!.signal.aborted, false);
});

test("a finished card says what changed since the agent started, however the turn ended", async () => {
  for (const [status, title] of [["completed", "Done"], ["interrupted", "Stopped"], ["failed", "Couldn't finish"]] as const) {
    const t = setup();
    const order: string[] = [];
    t.host.trackChanges = async (project) => {
      order.push(`start ${project}, ${t.turns.length} running`);
      return async () => (order.push("end"), { files: 2, added: 7, removed: 1, branch: "main", state: "not committed" });
    };
    await t.ask("codex", "go");
    assert.deepEqual(order, ["start api, 0 running"]);
    await t.end(status);
    assert.deepEqual(order.slice(1), ["end"]);
    const card = (t.sent as { embeds?: Card[] }[]).flatMap((message) => message.embeds ?? []).at(-1)!;
    assert.equal(card.data.title, title);
    assert.match(card.data.description!, /\nChanged 2 files, \+7 −1 · `main`, not committed$/);
  }
});

test("an agent that may only read isn't checked for changes", async () => {
  const t = setup();
  t.store.setSetting("level", "read");
  t.host.trackChanges = async () => assert.fail("looked");
  await t.ask("codex", "go");
  await t.end("completed");
  assert.equal(t.cards().at(-1), "Done");
});
