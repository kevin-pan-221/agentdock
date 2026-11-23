import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryQuestion, readDirectoryAnswer } from "../src/directories.js";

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
