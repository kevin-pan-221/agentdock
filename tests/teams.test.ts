import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection, type AnyThreadChannel, type Message } from "discord.js";
import { Access } from "../src/access.js";
import { Aliases } from "../src/discord/aliases.js";
import { addressedIn } from "../src/discord/mentions.js";
import { Teams } from "../src/discord/teams.js";
import { Store, type Agent } from "../src/store.js";

const ME = "900";
const ROB = "100";
const NIC = "200";
/** A person. */
const BOB = "300";
const BOTS = [ME, ROB, NIC];
/** Roles by ID: each bot's own, and the @name of each of its agents. */
const ROLES: Record<string, { name: string; botId?: string }> = {
  "1": { name: "amy-agents", botId: ME },
  "2": { name: "rob-agents", botId: ROB },
  "3": { name: "nic-agents", botId: NIC },
  "11": { name: "amy-codex" },
  "12": { name: "amy-claude" },
  "21": { name: "rob-claude" },
  "22": { name: "rob-codex" },
  "31": { name: "nic-claude" },
  "40": { name: "designers" },
};
const CODEX = "<@&11>";
const CLAUDE = "<@&12>";
const ROB_CLAUDE = "<@&21>";
const NIC_CLAUDE = "<@&31>";

/** Amy's bot, with Codex and Claude, in a server with Rob's and Nic's. Only amy may use her agents. */
function setup() {
  const store = new Store(":memory:");
  for (const id of ["codex", "claude"] as const) store.saveAgent({ id, ownerId: "amy", provider: id, name: id, model: null });
  store.setSetting("alias:g:codex", "11");
  store.setSetting("alias:g:claude", "12");
  const access = new Access(() => "amy", store);
  access.audience = "picked";
  const aliases = new Aliases(store, () => "amy-agents");
  const supervised: { agent: string; team: string[] }[] = [];
  const arrived: string[] = [];
  let noteTeam: string[] | undefined;
  const router = {
    noteArrived: (_thread: AnyThreadChannel, message: Message) => void arrived.push(message.id),
    supervisor: () => (supervised.length ? store.agent(supervised.at(-1)!.agent) : undefined),
    supervise: async (_thread: AnyThreadChannel, agent: Agent, team: string[]) => void supervised.push({ agent: agent.id, team }),
    teamIn: async () => noteTeam,
  };
  const teams = new Teams(store, router, aliases, access, () => ME, () => store.agent("codex"));
  const guild = { id: "g", members: { cache: new Collection<string, unknown>() }, roles: { cache: new Collection<string, unknown>() } };
  for (const [id, { name, botId }] of Object.entries(ROLES)) guild.roles.cache.set(id, { id, name, guild, tags: botId ? { botId } : null });
  const history: Message[] = [];
  const thread = {
    id: "t",
    guild,
    isThread: () => true,
    messages: {
      fetch: async ({ before }: { before?: string }) => new Collection(history.filter((sent) => !before || BigInt(sent.id) < BigInt(before)).reverse().map((sent) => [sent.id, sent])),
    },
  } as unknown as AnyThreadChannel;
  const replies: string[] = [];
  let next = 1000;
  const message = (author: string, content: string, channel: unknown = thread): Message => {
    const sent = {
      id: String(next++),
      createdTimestamp: next,
      content,
      author: { id: author, bot: BOTS.includes(author) },
      member: { roles: [] },
      guild,
      channel,
      mentions: {
        users: new Collection([...content.matchAll(/<@!?(\w+)>/g)].map(([, id]) => [id!, { id, bot: BOTS.includes(id!) }])),
        roles: new Collection([...content.matchAll(/<@&(\d+)>/g)].map(([, id]) => [id!, guild.roles.cache.get(id!)])),
      },
      reply: async ({ content: said }: { content: string }) => void replies.push(said),
    } as unknown as Message;
    if (channel === thread) history.push(sent);
    return sent;
  };
  const post = (author: string, content: string) => teams.count(message(author, content), thread);
  return { store, teams, supervised, arrived, thread, message, post, replies, access, noteTeam: (team: string[]) => void (noteTeam = team) };
}

test("the third agent tagged in a thread makes the first its supervisor, and later ones join the team", async () => {
  const t = setup();
  await t.post("amy", `${CODEX} make a game`);
  await t.post("amy", `${ROB_CLAUDE} look at this too`);
  assert.deepEqual(t.supervised, [], "two agents work without one");
  await t.post("amy", `${CODEX} and tests, with ${ROB_CLAUDE}`);
  assert.deepEqual(t.supervised, [], "tagging the same two again isn't a third");
  await t.post("amy", `${CLAUDE} do the menu`);
  assert.deepEqual(t.supervised, [{ agent: "codex", team: ["amy-codex", "rob-claude", "amy-claude"] }], "two agents on one bot count as two");
  await t.post("amy", `${CLAUDE} thanks`);
  assert.equal(t.supervised.length, 1, "nobody new, nothing to update");
  await t.post("amy", `${NIC_CLAUDE} do the sound`);
  assert.deepEqual(t.supervised[1], { agent: "codex", team: ["amy-codex", "rob-claude", "amy-claude", "nic-claude"] });
});

test("three agents in the request that opens a thread start with a supervisor, whatever is already in it", async () => {
  const t = setup();
  t.message(ROB, "-# **Claude** is in, and starts when @amy-codex hands it a part.");
  await t.teams.count(t.message("amy", `${CODEX} ${ROB_CLAUDE} ${NIC_CLAUDE} make a game`, { isThread: () => false }), t.thread, true);
  assert.deepEqual(t.supervised, [{ agent: "codex", team: ["amy-codex", "rob-claude", "nic-claude"] }]);
});

test("agents count when an agent brings them in: this bot's, or another's", async () => {
  const t = setup();
  await t.post("amy", `${CODEX} make a game`);
  await t.post(ME, `${CLAUDE} do the menu`);
  await t.post(ROB, `${NIC_CLAUDE} do the sound`);
  assert.deepEqual(t.supervised, [{ agent: "codex", team: ["amy-codex", "amy-claude", "nic-claude"] }]);
});

test("only the bot of the agent tagged first picks a supervisor", async () => {
  const second = setup();
  await second.post("amy", `${ROB_CLAUDE} ${CODEX} ${NIC_CLAUDE} make a game`);
  assert.deepEqual(second.supervised, [], "Rob's bot does");

  const late = setup();
  await late.post("bob", "<@100> fix the build");
  await late.post(ROB, "Fixed.");
  await late.post("amy", `${CODEX} ${ROB_CLAUDE} ${NIC_CLAUDE} now a game`);
  await late.post("amy", `${CODEX} ${CLAUDE} go on`);
  assert.deepEqual(late.supervised, [], "another bot's agent was here first");

  const brought = setup();
  await brought.post(ROB, `${CODEX} ${CLAUDE} ${NIC_CLAUDE} take these`);
  assert.deepEqual(brought.supervised, [], "a bot's message doesn't start a team");
  brought.access.audience = "everyone";
  await brought.post(ROB, `${CODEX} ${CLAUDE} ${NIC_CLAUDE} take these`);
  assert.deepEqual(brought.supervised, [], "even when anyone may use the agents");
});

test("people talking, and roles and people that aren't agents, don't count", async () => {
  const t = setup();
  t.message("bob", "shall we?");
  await t.post("amy", `${CODEX} make a game with <@${BOB}> and <@&40>`);
  await t.post("amy", `${ROB_CLAUDE} help`);
  assert.deepEqual(t.supervised, []);
  assert.equal(t.store.setting("team:t"), '["amy-codex","rob-claude"]');
});

test("someone who may not use the agent can't start a team with it", async () => {
  const t = setup();
  await t.post("bob", `${CODEX} ${ROB_CLAUDE} ${NIC_CLAUDE} make a game`);
  assert.deepEqual(t.supervised, []);
  await t.post("amy", `${CODEX} ${ROB_CLAUDE} ${NIC_CLAUDE} make a game`);
  assert.equal(t.supervised.length, 1, "someone who may still can");
});

test("a bot tagged without naming an agent is one member, known by its agent once that's named", async () => {
  const t = setup();
  await t.post("amy", `<@${ME}> make a game with <@${ROB}>`);
  await t.post(ROB, `<@${ME}> done`);
  await t.post("amy", `${CODEX} ${ROB_CLAUDE} go on`);
  await t.post("amy", `<@${ROB}> and you`);
  assert.deepEqual(t.supervised, []);
  assert.equal(t.store.setting("team:t"), '["amy-codex","rob-claude"]', "this bot's answering agent, and Rob's as named later");
  await t.post("amy", "<@&3> do the sound");
  assert.deepEqual(t.supervised, [{ agent: "codex", team: ["amy-codex", "rob-claude", "nic-agents"] }], "the bot's own role is the bot");
});

test("a report to this bot doesn't add its answering agent when another of its agents is on the team", async () => {
  const t = setup();
  await t.post("amy", `${CLAUDE} make a game`);
  await t.post("amy", `${ROB_CLAUDE} help`);
  await t.post(ROB, `<@${ME}> done`);
  assert.equal(t.store.setting("team:t"), '["amy-claude","rob-claude"]');
});

test("without @name roles, agents go by their own names", async () => {
  const t = setup();
  for (const id of ["codex", "claude"]) t.store.deleteSetting(`alias:g:${id}`);
  await t.post("amy", `<@${ME}> with <@${ROB}> and <@${NIC}>, make a game`);
  assert.deepEqual(t.supervised, [{ agent: "codex", team: ["codex", "rob-agents", "nic-agents"] }]);
});

test("every bot's message may be the shared note; a person's can't", async () => {
  const t = setup();
  await t.post(ROB, "note?");
  await t.post("amy", "note?");
  assert.deepEqual(t.arrived, ["1000"]);
});

test("take over: the picked agent leads the team the thread already has", async () => {
  const t = setup();
  t.message("amy", `${ROB_CLAUDE} ${CLAUDE} make a game`);
  t.message(ROB, `${NIC_CLAUDE} do the sound`);
  await t.teams.takeOver(t.message("amy", `${CLAUDE} take over`), t.store.agent("claude"));
  assert.deepEqual(t.supervised, [{ agent: "claude", team: ["amy-claude", "rob-claude", "nic-claude"] }], "from who was tagged, oldest first");
  assert.match(t.replies[0]!, /\*\*claude\*\* supervises this thread now/);

  t.noteTeam(["rob-claude", "nic-claude", "amy-codex"]);
  await t.teams.takeOver(t.message("amy", `${CODEX} take over`), t.store.agent("codex"));
  assert.deepEqual(t.supervised[1], { agent: "codex", team: ["amy-codex", "rob-claude", "nic-claude"] }, "from the shared note when there is one");
  await t.post("amy", "<@&22> join in");
  assert.deepEqual(t.supervised[2], { agent: "codex", team: ["amy-codex", "rob-claude", "nic-claude", "rob-codex"] }, "it keeps the team from then on");
});

test("a supervisor someone picked early still gets each new agent on its team", async () => {
  const t = setup();
  await t.teams.takeOver(t.message("amy", `${CODEX} take over`), t.store.agent("codex"));
  await t.post("amy", `${ROB_CLAUDE} help`);
  assert.deepEqual(t.supervised.map(({ team }) => team), [["amy-codex"], ["amy-codex", "rob-claude"]]);
});

test("take over is refused outside a thread, for someone without access, and for an agent that's off", async () => {
  const t = setup();
  await t.teams.takeOver(t.message("amy", "take over", { isThread: () => false }), t.store.agent("codex"));
  await t.teams.takeOver(t.message("bob", "take over"), t.store.agent("codex"));
  t.store.setAgentOff("codex", true);
  await t.teams.takeOver(t.message("amy", "take over"), t.store.agent("codex"));
  await t.teams.takeOver(t.message("amy", "take over"), undefined);
  assert.deepEqual(t.supervised, []);
  assert.equal(t.store.setting("team:t"), undefined);
  assert.match(t.replies.join("\n"), /^Say that in the thread.*\n\*\*codex\*\* isn't available to you here\.\n\*\*codex\*\* isn't.*\nMy agent isn't available/);
});

test("who a message is for: agents in the order tagged, once each, with the bots behind them", () => {
  const t = setup();
  const read = (content: string) => addressedIn(t.message("amy", content), ME, new Aliases(t.store, () => "amy-agents"));
  assert.deepEqual(read(`<@!${NIC}> ${CODEX}, with ${ROB_CLAUDE} and <@${NIC}>`), { tokens: [`<@${NIC}>`, CODEX, ROB_CLAUDE], mine: [CODEX], bots: [ROB, NIC, ME], opened: true });
  assert.deepEqual(read(`ask ${CODEX}`), { tokens: [CODEX], mine: [CODEX], bots: [ME], opened: false });
  assert.deepEqual(read(`<@${BOB}> <@&40> lunch?`), { tokens: [], mine: [], bots: [], opened: false });
  assert.deepEqual(read("<@&1> hi").mine, ["<@&1>"], "the bot's own role is the bot");
  const renamed = t.message("amy", CODEX);
  renamed.mentions.roles.get("11")!.name = "orbit-codex";
  assert.deepEqual(addressedIn(renamed, ME, new Aliases(t.store, () => "amy-agents")).mine, [CODEX], "whatever its role is called");
});
