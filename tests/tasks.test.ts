import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AnyThreadChannel, Interaction, Message, TextChannel } from "discord.js";
import { Access } from "../src/access.js";
import type { AgentRunner, TurnOptions } from "../src/agents/types.js";
import { Prompts } from "../src/discord/prompts.js";
import { Projects } from "../src/projects.js";
import { Store } from "../src/store.js";
import { TaskManager } from "../src/tasks.js";

function harness(projectNames: string[]) {
  const root = mkdtempSync(join(tmpdir(), "tasks-"));
  for (const name of projectNames) mkdirSync(join(root, name));
  const store = new Store(":memory:");
  const access = new Access(() => "owner", () => "role");
  const turns: TurnOptions[] = [];
  let finishTurn = () => {};
  const runner: AgentRunner = {
    runTurn: (options) => {
      turns.push(options);
      return new Promise((resolve) => (finishTurn = () => resolve({ status: "completed", sessionId: "s1" })));
    },
  };
  const tasks = new TaskManager(store, { claude: runner, codex: runner }, new Prompts(access), new Projects(root), access, "claude");

  const sent: { content: string; components?: unknown[] }[] = [];
  const card = { content: "", edit: async (next: { content: string }) => void (card.content = next.content) };
  const thread = {
    id: "thread1",
    name: "",
    parent: null,
    isThread: () => true,
    send: async (options: { content: string; components?: unknown[] }) => {
      sent.push(options);
      return { id: sent.length === 1 ? "card" : `m${sent.length}`, edit: async () => {} };
    },
    setName: async (name: string) => void (thread.name = name),
    sendTyping: async () => {},
    members: { add: async () => {} },
    messages: { fetch: async () => card },
  };
  const channel = {
    threads: {
      create: async ({ name }: { name: string }) => {
        thread.name = name;
        return thread;
      },
    },
  } as unknown as TextChannel;
  const replies: string[] = [];
  const message = { reply: async ({ content }: { content: string }) => void replies.push(content), react: async () => {} } as unknown as Message;
  return { store, tasks, turns, thread: thread as unknown as AnyThreadChannel, raw: thread, channel, sent, card, replies, message, root, done: () => finishTurn() };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("with one project, the first mention starts the agent there and names the thread", async () => {
  const h = harness(["api"]);
  await h.tasks.create(h.channel, "amy", null);
  assert.equal(h.store.task("thread1")?.project, "api");
  assert.match(h.sent[0]?.content ?? "", /Pick a project and agent/);

  await h.tasks.prompt(h.thread, h.message, "Fix the login bug\nmore detail");
  await settle();
  assert.equal(h.turns[0]?.cwd, join(h.root, "api"));
  assert.equal(h.turns[0]?.prompt, "Fix the login bug\nmore detail");
  assert.equal(h.raw.name, "Fix the login bug");
  assert.match(h.card.content, /\*\*Claude Code\*\* in `api`/);

  // A mention while the agent is busy waits, then goes in with the next turn.
  await h.tasks.prompt(h.thread, h.message, "also add a test");
  h.done();
  await settle();
  await settle();
  assert.equal(h.turns[1]?.prompt, "also add a test");
  assert.equal(h.turns[1]?.sessionId, "s1");
});

test("with several projects, a prompt waits until a project is picked", async () => {
  const h = harness(["api", "web"]);
  await h.tasks.create(h.channel, "amy", "Tidy up");
  assert.equal(h.store.task("thread1")?.project, null);
  await h.tasks.prompt(h.thread, h.message, "Rename the config");
  assert.equal(h.turns.length, 0);
  assert.match(h.replies[0] ?? "", /Pick a project/);

  const select = (user: string, value: string, roles: string[] = ["role"]) => {
    const updates: unknown[] = [];
    const replies: string[] = [];
    const interaction = {
      isStringSelectMenu: () => true,
      customId: "task:project",
      channelId: "thread1",
      channel: h.thread,
      user: { id: user },
      member: { roles },
      values: [value],
      update: async (options: unknown) => void updates.push(options),
      reply: async ({ content }: { content: string }) => void replies.push(content),
    } as unknown as Interaction;
    return { interaction, updates, replies };
  };

  const stranger = select("bob", "web");
  assert.equal(await h.tasks.handleCard(stranger.interaction), true);
  assert.match(stranger.replies[0] ?? "", /Only <@amy>/);
  assert.equal(h.store.task("thread1")?.project, null);

  const amy = select("amy", "web");
  await h.tasks.handleCard(amy.interaction);
  await settle();
  assert.equal(amy.updates.length, 1);
  assert.equal(h.turns[0]?.cwd, join(h.root, "web"));
  assert.equal(h.turns[0]?.prompt, "Rename the config");
  assert.equal(h.raw.name, "Tidy up", "a titled task keeps its title");

  const late = select("amy", "api");
  await h.tasks.handleCard(late.interaction);
  assert.match(late.replies[0] ?? "", /already started/);
});
