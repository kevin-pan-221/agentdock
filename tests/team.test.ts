import assert from "node:assert/strict";
import { test } from "node:test";
import { parseIntent } from "../src/intents.js";
import { joinTeam, noteContent, NoteTap, readNote, type Tagged } from "../src/team.js";

const agent = (name: string): Tagged => ({ name, bot: `${name.split("-")[0]}-agents`, botAgents: [], unnamed: false });
const bot = (name: string, botAgents: string[] = []): Tagged => ({ name, bot: name, botAgents, unnamed: true });

test("each of a bot's agents is on the team by itself, and the bot's own name isn't one more", () => {
  const team = joinTeam([], [agent("kpan-codex"), agent("kpan-claude"), agent("kpan-codex")]);
  assert.deepEqual(team, ["kpan-codex", "kpan-claude"]);
  assert.deepEqual(joinTeam(team, [bot("kpan-agents", ["kpan-codex", "kpan-claude"])]), team, "a report to @kpan-agents adds nobody");
  assert.deepEqual(joinTeam(["kpan-codex", "nic-agents"], [agent("nic-claude"), agent("nic-codex")]), ["kpan-codex", "nic-claude", "nic-codex"]);
  assert.deepEqual(joinTeam(["nic-agents"], [agent("nic-claude")]), ["nic-claude"], "first or not");
});

test("the shared note reads back as it was written, and fits in a message", () => {
  const note = { team: ["kpan-codex", "kpan-claude", "nic-claude"], body: "Goal: a game\n\n- menu: @nic-claude" };
  assert.deepEqual(readNote(noteContent(note)), note);
  assert.deepEqual(readNote(noteContent({ team: ["kpan-codex"], body: "x" })), { team: ["kpan-codex"], body: "x" });
  const long = noteContent({ ...note, body: "x".repeat(5000) });
  assert.ok(long.length <= 2000);
  assert.match(long, /x…\n-# /, "cut, with the line under it kept");
  assert.match(noteContent(note, 1_700_000_000_000), /updated <t:1700000000:R>/);
});

test("only a whole shared note counts as one", () => {
  const [header, ...rest] = noteContent({ team: ["kpan-codex"], body: "Goal: a game" }).split("\n");
  assert.equal(readNote(`Here's ours:\n${rest.join("\n")}`), undefined);
  assert.equal(readNote(`${header}\nno supervisor\n-# end`), undefined);
  assert.equal(readNote(header!), undefined);
});

test("a note is taken out of a reply however it streams, and one never closed is shown", () => {
  for (const size of [1, 3, 7, 1000]) {
    const notes: string[] = [];
    const tap = new NoteTap((body) => notes.push(body));
    const reply = "Done [see docs].\n\n[note]\nGoal: a game\n[/note]\nNext, the [menu].";
    let shown = "";
    for (let at = 0; at < reply.length; at += size) shown += tap.push(reply.slice(at, at + size));
    shown += tap.end();
    assert.equal(shown, "Done [see docs].\n\n\nNext, the [menu].");
    assert.deepEqual(notes, ["Goal: a game"]);
  }
  const live = new NoteTap(() => {});
  assert.equal(live.push("Looking at [the"), "Looking at [the", "what can't be a note shows at once");
  assert.equal(live.push(" menu] [no"), " menu] ", "what could be one waits");
  assert.equal(live.push("pe]"), "[nope]");
  const open = new NoteTap(() => assert.fail("not a whole note"));
  assert.equal(open.push("Hi\n[note]\nGoal") + open.end(), "Hi\n[note]\nGoal");
});

test("\"take over\" picks the supervisor, only as the whole message", () => {
  assert.deepEqual(parseIntent("take over"), { kind: "supervise" });
  assert.equal(parseIntent("take over the menu work from nic"), undefined);
});
