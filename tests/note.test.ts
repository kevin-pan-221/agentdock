import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "discord.js";
import { registerSecret } from "../src/secrets.js";
import { noteContent } from "../src/team.js";
import { harness } from "./harness.js";

const TEAM = ["amy-codex", "amy-claude", "rob-claude"];
type Posted = { id: string; content: string; author: { id: string; bot: boolean } };

/** Amy's Codex and Claude in a thread whose shared note can be posted, edited and read back. */
function setup(fails: { pin?: boolean; edit?: boolean } = {}) {
  const h = harness(["api"], { aliases: { codex: { id: "60", name: "amy-codex" }, claude: { id: "61", name: "amy-claude" } } });
  h.store.saveAgent({ id: "claude", ownerId: "amy", provider: "claude", name: "Claude Code", model: null });
  const thread = h.thread as unknown as { client: unknown; send: (message: { content: string }) => Promise<{ id: string }>; messages: { fetch: (options: unknown) => Promise<unknown> } };
  thread.client = { user: { id: "999" } };
  const pinned: string[] = [];
  const put = (id: string, author: string, content: string): Posted => {
    const posted = {
      id,
      content,
      get cleanContent() { return this.content; },
      author: { id: author, bot: author !== "bob", displayName: author },
      createdTimestamp: Number(id),
      edit: async (to: { content: string }) => {
        // Slower than everything else here, as Discord can be.
        for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
        if (fails.edit) throw new Error("Missing Access");
        posted.content = to.content;
      },
      pin: async () => {
        if (fails.pin) throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
        pinned.push(id);
      },
    };
    h.history.set(id, posted);
    return posted;
  };
  const send = thread.send;
  thread.send = async (message) => {
    const sent = await send(message);
    return message.content?.startsWith("📋") ? put(sent.id, "999", message.content) : sent;
  };
  const page = thread.messages.fetch;
  thread.messages.fetch = async (options) => (typeof options === "string" ? h.history.get(options) : page(options));
  const inThread = h.thread as never;
  const agent = (id: string) => h.store.agent(id)!;
  let next = 1000;
  /** Someone asks one of amy's agents for something; resolves once its turn has started. */
  const ask = async (id: string, text: string) => {
    const message = { id: String(next++), author: { id: "amy" }, member: { roles: ["role"] }, channel: h.thread, mentions: { users: new Map() }, reply: async () => {}, react: async () => {}, reactions: { cache: new Map() } } as unknown as Message;
    await h.router.handle(message, agent(id), text, { id: "amy", member: { roles: ["role"] } as never }, async () => inThread);
    await h.settle();
    return h.turns.at(-1)!.prompt;
  };
  const finish = async (sessionId: string | null = "s") => {
    h.finishers.at(-1)!({ status: "completed", sessionId });
    await h.settle();
  };
  return {
    ...h,
    pinned,
    put,
    ask,
    finish,
    supervise: (id: string, team: string[]) => h.router.supervise(inThread, agent(id), team),
    arrived: (message: Posted) => h.router.noteArrived(inThread, message as unknown as Message),
    /** Every shared note in the thread, as it reads now. */
    notes: () => [...h.history.values()].map((message) => (message as Posted).content).filter((content) => content.startsWith("📋")),
  };
}

test("a new supervisor gets one pinned note with its team, which later changes edit in place", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  assert.match(t.notes()[0]!, /👑 \*\*@amy-codex\*\* · supervisor\n├ @amy-claude\n└ @rob-claude/);
  assert.equal(t.pinned.length, 1);

  t.says.push("On it.\n\n[note]\nGoal: a cooking game\n[/note]\n\nStarting now.");
  const asked = await t.ask("codex", "make a game");
  assert.match(asked, /You're this thread's supervisor\. .*Under it: @amy-claude, @rob-claude\./s);
  assert.match(asked, /for what people see or play, a screenshot or clip you've opened and looked at/);
  await t.finish();
  await t.supervise("codex", [...TEAM, "nic-claude"]);
  assert.equal(t.notes().length, 1);
  assert.match(t.notes()[0]!, /├ @rob-claude\n└ @nic-claude\nGoal: a cooking game\n/, "a new member keeps what was written");
  assert.equal(t.pinned.length, 1);

  const said = t.voiced.join("\n");
  assert.match(said, /^-# amy's Codex · supervisor\nOn it\./);
  assert.match(said, /Starting now\./);
  assert.doesNotMatch(said, /\[\/?note\]|cooking game/, "the note isn't posted as talk too");
});

test("an agent is given the note when it changed or its session is new, and not again otherwise", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  assert.match(await t.ask("claude", "check the menu"), /kept by its supervisor.*\nSupervisor: @amy-codex\. Under it: @amy-claude, @rob-claude\./);
  assert.doesNotMatch(t.turns.at(-1)!.prompt, /You're this thread's supervisor|📋/);
  await t.finish();
  assert.doesNotMatch(await t.ask("claude", "and the prices"), /Supervisor: /);
  await t.finish();
  await t.supervise("codex", [...TEAM, "nic-claude"]);
  assert.match(await t.ask("claude", "and the sound"), /Under it: @amy-claude, @rob-claude, @nic-claude\./);
  await t.finish();
  t.store.saveSession({ ...t.store.session("thread1", "claude")!, sessionId: null });
  assert.match(await t.ask("claude", "go on"), /Supervisor: @amy-codex/, "a new session knows nothing yet");
});

test("the supervisor isn't shown its own change, and is reminded of the note only when work comes back to it", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("[note]\nGoal: a cooking game\n[/note]\nDone.");
  await t.ask("codex", "make a game");
  await t.finish();
  assert.doesNotMatch(await t.ask("codex", "and sound"), /cooking game|You supervise this thread/);
  await t.finish();
  t.says.push("@amy-codex done: the menu works");
  await t.ask("claude", "do the menu");
  await t.finish();
  assert.equal(t.turns.at(-1)!.provider, "codex");
  assert.match(t.turns.at(-1)!.prompt, /You supervise this thread: if what came in changes the shared note/);
});

test("an agent the supervisor hands work to starts with the note from that same reply", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("[note]\nStack: Unity\n[/note]\n\n@amy-claude build the menu.");
  await t.ask("codex", "make a game");
  await t.finish();
  assert.equal(t.turns.at(-1)!.provider, "claude");
  assert.match(t.turns.at(-1)!.prompt, /\nStack: Unity\n/);
});

test("two changes at once both land", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("[note]\nStack: Unity\n[/note]\nOn it.");
  const asked = t.ask("codex", "make a game");
  const joined = t.supervise("codex", [...TEAM, "nic-claude"]);
  await Promise.all([asked, joined]);
  await t.settle();
  assert.equal(t.notes().length, 1);
  assert.match(t.notes()[0]!, /└ @nic-claude\nStack: Unity\n/);

  const first = setup();
  await Promise.all([first.supervise("codex", TEAM), first.supervise("codex", [...TEAM, "nic-claude"])]);
  assert.equal(first.notes().length, 1, "never two notes");
  assert.match(first.notes()[0]!, /└ @nic-claude/);
});

test("a note the supervisor never closed is shown, not lost", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("On it.\n\n[note]\nStack: Unity");
  await t.ask("codex", "make a game");
  await t.finish();
  assert.match(t.voiced.join("\n"), /Stack: Unity/);
});

test("only the supervisor's reply can change the note", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("[note]\nmine now\n[/note]");
  await t.ask("claude", "check the menu");
  await t.finish();
  assert.doesNotMatch(t.notes()[0]!, /mine now/);
  assert.match(t.voiced.join("\n"), /mine now/, "anyone else's is just text");
  assert.doesNotMatch(t.voiced.join("\n"), /Claude Code · supervisor/);
});

test("a note is pinned once the bot may, and stays as people keep it after that", async () => {
  const fails = { pin: true };
  const t = setup(fails);
  await t.supervise("codex", TEAM);
  assert.equal(t.pinned.length, 0);
  fails.pin = false;
  await t.supervise("codex", TEAM);
  assert.equal(t.pinned.length, 1, "the next change pins it");
  await t.supervise("codex", TEAM);
  assert.equal(t.pinned.length, 1, "someone unpinning it isn't overruled");
});

test("a note that was deleted comes back with the next change; one that can't be pinned or edited doesn't stop the work", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  t.history.clear();
  await t.supervise("codex", TEAM);
  assert.equal(t.notes().length, 1);

  const unpinned = setup({ pin: true });
  await unpinned.supervise("codex", TEAM);
  await unpinned.supervise("codex", TEAM);
  assert.equal(unpinned.notes().length, 1);
  assert.equal(unpinned.sent.filter(({ content }) => content?.includes("**Pin Messages** permission")).length, 1, "the thread hears why, once");

  const stuck = setup({ edit: true });
  await stuck.supervise("codex", TEAM);
  stuck.says.push("[note]\nStack: Unity\n[/note]\nStarting now.");
  await stuck.ask("codex", "make a game");
  await stuck.finish();
  assert.match(stuck.voiced.join("\n"), /Starting now\./);
  assert.equal(stuck.store.session("thread1", "codex")?.status, "done");
});

test("secrets don't reach the note", async () => {
  registerSecret("made-up-secret-value-1234");
  const t = setup();
  await t.supervise("codex", TEAM);
  t.says.push("[note]\nKey: made-up-secret-value-1234\n[/note]\nOn it.");
  await t.ask("codex", "make a game");
  await t.finish();
  assert.match(t.notes()[0]!, /Key: /);
  assert.doesNotMatch(t.notes()[0]!, /made-up-secret-value-1234/);
});

test("when another bot's agent takes over, this one stops supervising and its note points there", async () => {
  const t = setup();
  await t.supervise("codex", TEAM);
  const mine = [...t.history.values()].find((message) => (message as Posted).content.startsWith("📋")) as Posted;
  t.arrived(t.put("900", "bot-rob", noteContent({ team: ["rob-claude", "amy-codex"], body: "Goal: a cooking game" })));
  await t.settle();
  assert.equal(t.router.supervisor("thread1"), undefined);
  assert.equal(t.store.setting("team:thread1"), "[]", "nor does it keep count of the team");
  assert.equal(mine.content, "-# @rob-claude supervises now, and keeps the shared note.");
  t.says.push("[note]\nmine now\n[/note]");
  const prompt = await t.ask("codex", "go on");
  assert.match(prompt, /Supervisor: @rob-claude.*\nGoal: a cooking game/);
  assert.doesNotMatch(prompt, /You're this thread's supervisor/);
  await t.finish();
  assert.match(t.notes()[0]!, /Goal: a cooking game/);
  assert.equal(t.notes().length, 1);

  await t.supervise("codex", ["amy-codex", "rob-claude"]);
  assert.match(t.notes().at(-1)!, /@amy-codex\*\* · supervisor\n└ @rob-claude\nGoal: a cooking game/, "and back: in a note of its own, since it can't edit Rob's");
  assert.equal(t.notes().length, 2);
});

test("only a newer note from another bot replaces the one in use", async () => {
  const t = setup();
  const note = (by: string) => noteContent({ team: [by], body: "x" });
  t.arrived(t.put("500", "bot-rob", note("rob-claude")));
  t.arrived(t.put("400", "bot-nic", note("nic-claude")));
  assert.equal(t.store.setting("note:thread1"), "500", "an older one doesn't");
  assert.equal(t.store.setting("team:thread1"), undefined, "a bot that didn't supervise has nothing to hand over");
  t.arrived(t.put("550", "999", note("amy-codex")));
  t.arrived(t.put("560", "bot-nic", "📋 note to self"));
  assert.equal(t.store.setting("note:thread1"), "500");
});

test("a bot that missed the note finds it while catching up", async () => {
  const t = setup();
  t.put("900", "bot-rob", noteContent({ team: ["rob-claude", "amy-codex"], body: "Goal: a cooking game" }));
  const prompt = await t.ask("codex", "go on");
  assert.match(prompt, /Supervisor: @rob-claude/);
  assert.equal(prompt.split("Goal: a cooking game").length - 1, 1, "once, not as a message too");
});

test("catching up looks past agents' progress lines, to the 50 latest things said since the agent last looked", async () => {
  const t = setup();
  t.history.clear();
  t.put("100", "bob", "use the blue button");
  for (let id = 101; id < 350; id++) t.put(String(id), "bot-rob", "-# Running tests\n-# Reading app.ts");
  const prompt = await t.ask("codex", "carry on");
  assert.match(prompt, /bob: use the blue button\n/);
  assert.doesNotMatch(prompt, /Reading app\.ts/);
  await t.finish();

  for (let id = 2000; id < 2060; id++) t.put(String(id), "bob", `idea ${id}`);
  t.nextRequestId(3000);
  await t.ping("amy", "now the docs");
  await t.settle();
  const later = t.turns.at(-1)!.prompt;
  assert.doesNotMatch(later, /blue button/, "it has that already");
  assert.deepEqual([...later.matchAll(/idea (\d+)/g)].map(([, id]) => Number(id)), Array.from({ length: 50 }, (_, index) => 2010 + index));
});

test("catching up stops at what the agent last saw, and gives up after a few pages", async () => {
  const t = setup();
  t.history.clear();
  t.nextRequestId(4000);
  for (let id = 1; id < 4000; id++) t.put(String(id), "bot-rob", "-# Reading app.ts");
  const pages: (string | undefined)[] = [];
  const fetch = t.thread.messages.fetch;
  t.thread.messages.fetch = async (options) => {
    if (options?.before) pages.push(options.before);
    return fetch(options);
  };
  await t.ping("amy", "carry on");
  await t.settle();
  assert.ok(pages.length > 1 && pages.length <= 15, `looked back ${pages.length} times`);
  await t.finish();
  pages.length = 0;
  for (let id = 4001; id < 4150; id++) t.put(String(id), "bot-rob", "-# Reading app.ts");
  t.nextRequestId(5000);
  await t.ping("amy", "and sound");
  await t.settle();
  assert.ok(pages.every((before) => Number(before) > 4000), "nothing it already had");
});

test("a thread whose messages can't be read still gets its work done", async () => {
  const t = setup();
  t.thread.messages.fetch = async () => {
    throw new Error("Missing Access");
  };
  assert.match(await t.ask("codex", "carry on"), /Request from Amy[^\n]*\ncarry on$/);
});
