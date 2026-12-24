import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Collection, type AnyThreadChannel, type Message } from "discord.js";
import { Prompts } from "../src/discord/prompts.js";
import { isReport, MAX_HANDOFFS, Router } from "../src/router.js";
import { harness } from "./harness.js";

/** Two people's bots in one thread: each knows the other as a member. */
const BOTS = { lead: { id: "999", name: "amy-agents" }, helper: { id: "777", name: "lee-agents" } };
type Bot = keyof typeof BOTS;
type Side = ReturnType<typeof bot>;

/** One bot, with the other as a member of its server. Its agents end their turns with `end`. */
function bot(other: Bot, roles: string[] = []) {
  const h = harness(["api"]);
  const { id, name } = BOTS[other];
  (h.thread.guild.members as unknown as { cache: Collection<string, unknown> }).cache = new Collection([
    [id, { id, user: { bot: true, username: name }, roles: { cache: new Collection(roles.map((role) => [role, { id: role, name: role }])) } }],
  ]);
  (h.thread.guild as unknown as { roles: { cache: Collection<string, unknown> } }).roles = { cache: new Collection(roles.map((role, index) => [String(index), { id: String(index), name: role, mentionable: true, managed: false }])) };
  const end = async (status: "completed" | "interrupted" | "failed" = "completed") => {
    h.finishers.at(-1)!({ status, sessionId: "s", ...(status === "failed" ? { error: "usage limit reached" } : {}) });
    await h.settle();
    await h.settle();
  };
  return { ...h, end };
}

let nextId = 5000;
/** Every id the harness may have given a bot's messages: a helper's card replies to the one that briefed it. */
const POSTED = Array.from({ length: 40 }, (_, i) => String(600 + i));
/** What the bot does with a message from the other's that mentions it. Undefined when it doesn't pass it on. */
async function hear(to: Side, from: Bot, text: string, router = to.router, provider?: string) {
  const { id, name } = BOTS[from];
  if (router.handOff("thread1") > router.maxHandOffs("thread1")) return undefined;
  const match = await router.reportArrived("thread1", id, async () => POSTED, provider);
  if (match.drop) return undefined;
  const message = { id: String(nextId++), content: text, author: { id, bot: true, username: name, displayName: name }, member: { displayName: name }, channel: to.thread, reply: async () => {}, react: async () => {}, mentions: { users: new Map() }, reactions: { cache: new Map() } };
  await router.handle(message as unknown as Message, to.store.agent("codex")!, text, { id: "amy", member: { roles: ["role"] } as never, startedWith: "build the shop" }, async () => to.thread as never);
  await to.settle();
  return true;
}

/** How many turns one report leads to, when agents say what's below and never mention each other. */
async function turnsAfterReport(lead: Side, helper: Side, router?: Router) {
  let at: Bot = "lead";
  let text: string | undefined = "<@999> done: store on abc123, tests pass";
  let turns = 0;
  while (text && turns < 10) {
    const here: Side = at === "lead" ? lead : helper;
    const other: Bot = at === "lead" ? "helper" : "lead";
    here.says.push("Noted, nothing more to do.");
    const before = here.voiced.length;
    if (!(await hear(here, other, text, at === "lead" ? router : undefined))) break;
    turns++;
    await here.end();
    text = here.voiced.slice(before).find((said) => said.includes(`<@${BOTS[other].id}>`));
    at = other;
  }
  return turns;
}

const briefed = async (lead: Side, says = "@lee-agents build the store and report back") => {
  lead.says.push(says);
  await lead.ping("amy", "build the shop");
  await lead.settle();
};

test("a finished report is never answered as if it were work, so two bots can't go on by themselves", async () => {
  const usual = bot("helper");
  await briefed(usual);
  await usual.end();
  assert.equal(await turnsAfterReport(usual, bot("lead")), 1);

  const before = bot("helper");
  await briefed(before);
  await before.end();
  const restarted = new Router(before.store, before.host, new Prompts(), before.access, () => "<@999>");
  assert.equal(await turnsAfterReport(before, bot("lead"), restarted), 1, "after a restart");

  assert.equal(await turnsAfterReport(bot("helper"), bot("lead")), 1, "with no record of the brief at all");
});

test("a brief counts from when it's posted: stopping its lead mid-turn ends it, and its report isn't passed on", async () => {
  const lead = bot("helper");
  await briefed(lead, "@lee-agents build the store\n\nNow the API");
  assert.equal(JSON.parse(lead.store.setting("briefs:thread1")!)[0].state, "open", "recorded while the lead still works");
  lead.router.stop("thread1", { id: "amy", member: { roles: ["role"] } as never });
  await lead.end("interrupted");
  assert.equal(await turnsAfterReport(lead, bot("lead")), 0);
});

test("shutting down isn't stopping: the brief is still open afterwards", async () => {
  const lead = bot("helper");
  await briefed(lead, "@lee-agents build the store\n\nNow the API");
  lead.router.shutdown();
  await lead.end("interrupted");
  assert.equal(JSON.parse(lead.store.setting("briefs:thread1")!)[0].state, "open");
});

test("a report opens a line with its outcome; a brief that mentions being done isn't one", () => {
  for (const report of ["-# Codex · for Amy\n<@999> done: **Codex** finished your brief without mentioning you", "Built it.\n\n<@999> **Done.** Pushed abc", "done (for the store) — <@999>", "<@999> ran out: usage limit", "- blocked, no key"])
    assert.ok(isReport(report), report);
  for (const brief of ["<@999> build the store", "<@999> Done when the tests pass", "<@999> is the store done? If so, review it", "Done means pushed"]) assert.ok(!isReport(brief), brief);
});

test("the person is pinged once, when the lead and all its helpers are done", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const lead = bot("helper", ["lee-codex", "lee-claude"]);
    await briefed(lead, "@lee-codex build the store\n\n@lee-claude build the menu");
    mock.timers.tick(10 * 60_000);
    await lead.end();
    const pings = () => lead.voiced.filter((said) => said.includes("<@amy>"));
    assert.deepEqual(pings(), [], "the helpers are still at work");
    lead.store.setSetting("finalizing:thread1", "1"); // hears each report as it comes
    await hear(lead, "helper", "<@999> done: store on a1", undefined, "codex");
    await lead.end();
    assert.deepEqual(pings(), [], "one of the two is");
    lead.says.push("@lee-claude use the blue theme and go on.");
    await hear(lead, "helper", "<@999> question: which theme?", undefined, "claude");
    await lead.end();
    assert.deepEqual(pings(), [], "it only answered a question");
    await hear(lead, "helper", "<@999> done: menu on b2", undefined, "claude");
    await lead.end();
    assert.deepEqual(pings(), ["-# <@amy> **amy's Codex** is done here, and so is everyone it handed work to."]);
  } finally {
    mock.timers.reset();
  }
});

test("work cut off by the cap on hand-offs isn't called done", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const lead = bot("helper");
    await briefed(lead);
    mock.timers.tick(10 * 60_000);
    await lead.end();
    for (let i = 0; i < MAX_HANDOFFS; i++) lead.router.handOff("thread1");
    await lead.router.reportArrived("thread1", "777", async () => POSTED);
    lead.router.handOff("thread1");
    await lead.router.handle({ id: "9000", content: "", author: { id: "777", bot: true, username: "lee-agents", displayName: "lee-agents" }, member: null, channel: lead.thread, reply: async () => {}, react: async () => {}, mentions: { users: new Map() }, reactions: { cache: new Map() } } as unknown as Message, lead.store.agent("codex")!, "more", { id: "amy", member: { roles: ["role"] } as never }, async () => lead.thread as never);
    await lead.settle();
    await lead.end();
    assert.ok(!lead.voiced.some((said) => said.includes("is done here")));
  } finally {
    mock.timers.reset();
  }
});

test("a lead that runs out on a helper's report pings the person, and later reports wait until it's back", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const lead = bot("helper", ["lee-codex", "lee-claude"]);
    await briefed(lead, "@lee-codex build the store\n\n@lee-claude build the menu");
    mock.timers.tick(10 * 60_000);
    await lead.end();
    lead.store.setSetting("finalizing:thread1", "1");
    for (const provider of ["codex", "claude"]) {
      await hear(lead, "helper", "<@999> done: pushed", undefined, provider);
      await lead.end("failed");
    }
    const failures = lead.sent.filter((message) => message.content?.includes("couldn't finish")) as { content: string; allowedMentions?: { users?: string[] } }[];
    assert.deepEqual(failures.map((message) => message.allowedMentions?.users), [["amy"]], "it isn't woken only to fail again");
    assert.equal(lead.turns.length, 2);
    assert.ok(lead.sent.some((message) => /is out of usage for 1h.*this waits until then/.test(message.content ?? "")));
    assert.ok(!lead.voiced.some((said) => said.includes("is done here")), "failed isn't done");
  } finally {
    mock.timers.reset();
  }
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (h: Side, met: () => boolean) => {
  for (let i = 0; i < 600 && !met(); i++) {
    await pause(5);
    await h.settle();
  }
};

const MINUTE = 60_000;
/** Runs a test on a clock of its own: `pass` moves it on, so a busy machine changes nothing. */
const simulated = (body: (pass: (h: Side, ms: number) => Promise<void>) => Promise<void>) => async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  try {
    await body(async (h, ms) => {
      for (let passed = 0; passed < ms; passed += MINUTE) {
        mock.timers.tick(MINUTE);
        await h.settle();
      }
    });
  } finally {
    mock.timers.reset();
  }
};

test("another bot's helper that's working but has long been quiet: the person is pinged, the lead goes on, and it's said once", simulated(async (pass) => {
  const lead = bot("helper");
  lead.router.checkIns = { firstMs: 3 * MINUTE, againMs: 10 * MINUTE, stuckMs: 20 * MINUTE };
  await briefed(lead);
  await lead.end();
  const post = (id: string, content: string, embeds: unknown[] = []) => lead.history.set(id, { id, content, author: { id: "777", bot: true }, embeds, createdTimestamp: Date.now() });
  post("900", "", [{ title: "Working", description: "**Codex** · gpt-6" }]);
  // Steps show it's getting on with it.
  for (let i = 0; i < 12; i++) {
    await pass(lead, 5 * MINUTE);
    post(String(901 + i), "-# Running `npm test`");
  }
  assert.equal(lead.turns.length, 1, "at work, so left to it");
  await pass(lead, 30 * MINUTE);
  assert.equal(lead.turns.length, 2);
  assert.match(lead.turns[1]!.prompt, /AgentDock check-in:\n@lee-agents has had your brief for 1h 23m and has been quiet for a long while/);
  const notes = () => lead.voiced.filter((said) => said.includes("quiet for a while"));
  assert.match(notes()[0]!, /^-# <@amy> @lee-agents has been quiet for a while/);
  await lead.end();
  await pass(lead, 60 * MINUTE);
  assert.equal(notes().length, 1);
  assert.equal(lead.router.working, false, "nothing waits for it any more");
  await hear(lead, "helper", "<@999> done: sorry, slow build");
  assert.equal(lead.turns.length, 3, "a late report still reaches the lead");
}));

test("a helper on this bot that has long been quiet is told of too, but not one that keeps going", simulated(async (pass) => {
  // Handed work alone, a helper has the lead's folder; beside another, one of its own.
  for (const [goesOn, alone] of [[true, true], [false, true], [false, false]] as const) {
    const h = bot("helper");
    h.host.worktree = async (project, id) => ({ project: `${project}@${id}`, branch: id });
    h.router.checkIns = { firstMs: 3 * MINUTE, againMs: 10 * MINUTE, stuckMs: 20 * MINUTE };
    h.store.saveAgent({ id: "claude", ownerId: "amy", provider: "claude", name: "Claude Code", model: null });
    if (!alone) h.store.saveAgent({ id: "antigravity", ownerId: "amy", provider: "antigravity", name: "Antigravity", model: null });
    await briefed(h, `@Claude build the store${alone ? "" : " and @Antigravity the menu"}`);
    await h.end();
    const helpers = alone ? 1 : 2;
    assert.equal(h.turns.length, 1 + helpers);
    for (let i = 0; i < 12; i++) {
      await pass(h, 5 * MINUTE);
      if (goesOn) h.turns[1]!.handlers.onText("still at it ");
    }
    const told = h.voiced.filter((said) => /<@amy> @[\w ]+ has been quiet for a while/.test(said));
    assert.equal(told.length, goesOn ? 0 : helpers);
    assert.equal(h.turns.length, 1 + helpers + (alone ? 0 : 1), "the lead is woken when it can go on");
    if (!goesOn) assert.match(told[0]!, alone ? /can't go on until it ends, so press Stop/ : /carries on without it/);
  }
}));

test("after a restart, the lead hears of a report that came while nobody listened", async () => {
  const before = bot("helper");
  await briefed(before);
  await before.end();
  before.history.set("900", { id: "900", content: "<@999> done: store on a1", author: { id: "777", bot: true }, embeds: [{ title: "Done" }], createdTimestamp: Date.now() + 1 });
  const router = new Router(before.store, before.host, new Prompts(), before.access, () => "<@999>");
  router.checkIns = { firstMs: 1, againMs: 5, stuckMs: 60_000 };
  await router.resumeBriefs(async () => before.thread as unknown as AnyThreadChannel);
  await until(before, () => before.turns.length === 2);
  assert.match(before.turns[1]!.prompt, /@lee-agents reported while AgentDock was restarting/);
});
