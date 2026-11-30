import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryQuestion, readDirectoryAnswer, resolveDirectory, takeDirectory } from "../src/directories.js";

const projects = ["shieldy", "api", "web", "agent-dock", "docs"];
const listed = projects.slice(0, 3);

test("an answer is a number from the list, an exact name, 'none' or 'new …'", () => {
  assert.deepEqual(readDirectoryAnswer("2", listed, projects), { project: "api" }, "numbered as the question listed them");
  assert.deepEqual(readDirectoryAnswer("web", listed, projects), { project: "web" });
  assert.deepEqual(readDirectoryAnswer("`API`.", listed, projects), { project: "api" }, "any case, backticks and a full stop are fine");
  assert.deepEqual(readDirectoryAnswer("docs", listed, projects), { project: "docs" }, "one past the list, by name");
  assert.deepEqual(readDirectoryAnswer("new my-app", listed, projects), { create: "my-app" });
  assert.deepEqual(readDirectoryAnswer("new directory called scratch", listed, projects), { create: "scratch" });
  assert.deepEqual(readDirectoryAnswer("clone kevin-pan-221/agentdock", listed, projects), { clone: "kevin-pan-221/agentdock" });
  assert.deepEqual(readDirectoryAnswer("clone <https://github.com/OpiusCorp/shieldy>", listed, projects), { clone: "https://github.com/OpiusCorp/shieldy" });
  for (const none of ["none", "None.", "`none`"]) assert.deepEqual(readDirectoryAnswer(none, listed, projects), { project: ".none" }, none);
});

test("anything else is no answer: no guessing at close names or sentences", () => {
  for (const text of ["4", "0", "the web one", "fix the bug in web", "shield", "agent dock", "no repo", "doesn't matter", "work in shieldy"])
    assert.equal(readDirectoryAnswer(text, listed, projects), undefined, text);
});

test("the question offers none and new first, then the directories by number, most recently changed first", () => {
  assert.equal(
    directoryQuestion(["shieldy", "api"], 17, "@kpan-codex"),
    [
      "Which directory is this task in for @kpan-codex? Every agent here on this bot works there. Reply with one of these:",
      "- `none`: no directory, for work that doesn't need one",
      "- `new my-app`: a new directory, called whatever follows `new`",
      "- `clone owner/repo`: copy a GitHub repo here, with this machine's GitHub login",
      "",
      "1. `shieldy`",
      "2. `api`",
      "-# Or any of the other 15 by name.",
    ].join("\n"),
  );
  assert.doesNotMatch(directoryQuestion([]), /\d\./, "no directories yet: just none and new");
});

test("dir: or repo: names a request's directory, wherever it sits, and comes out of the request", () => {
  assert.deepEqual(takeDirectory("dir:web fix the login page"), { text: "fix the login page", directory: "web" });
  assert.deepEqual(takeDirectory("fix the login page in repo:kevin/shieldy."), { text: "fix the login page in", directory: "kevin/shieldy" });
  assert.deepEqual(takeDirectory("build it dir:`agent-dock` today"), { text: "build it today", directory: "agent-dock" });
  assert.deepEqual(takeDirectory("dir:none ask bubby about schedulers"), { text: "ask bubby about schedulers", directory: "none" });
  for (const text of ["fix the bug in web", "the dir: is wrong", "see http://x.dev/dir:web", "repo: the thing"])
    assert.deepEqual(takeDirectory(text), { text }, text);
});

test("a named directory is one this machine has, a repo to clone, or neither, with close names", () => {
  assert.deepEqual(resolveDirectory("WEB", projects), { project: "web" });
  assert.deepEqual(resolveDirectory("none", projects), { project: ".none" });
  assert.deepEqual(resolveDirectory("kevin/shieldy", projects), { project: "shieldy" }, "a repo this machine has works in its copy");
  assert.deepEqual(resolveDirectory("https://github.com/kevin/autotrader", projects), { clone: "kevin/autotrader" });
  assert.deepEqual(resolveDirectory("shield", projects), { similar: ["shieldy"] });
  assert.deepEqual(resolveDirectory("agent", projects), { similar: ["agent-dock"] });
  assert.deepEqual(resolveDirectory("zzz", projects), { similar: [] });
  assert.deepEqual(readDirectoryAnswer("dir:web", listed, projects), { project: "web" }, "answering the question the same way works");
});
