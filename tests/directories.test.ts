import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryQuestion, namedDirectory, readDirectoryAnswer, recentDirectory } from "../src/directories.js";

const projects = ["shieldy", "api", "web", "agent-dock", "docs"];

test("a request names its directory with 'in', a backtick, 'repo', or a distinctive bare name", () => {
  assert.equal(namedDirectory("fix the login bug in shieldy", projects), "shieldy");
  assert.equal(namedDirectory("add a test on the api", projects), "api");
  assert.equal(namedDirectory("`web`: bump react", projects), "web");
  assert.equal(namedDirectory("the web repo has a broken build", projects), "web");
  assert.equal(namedDirectory("why is shieldy slow?", projects), "shieldy", "a long name counts bare");
  assert.equal(namedDirectory("look at agent-dock's README", projects), "agent-dock");
  assert.equal(namedDirectory("in Shieldy, rename the util", projects), "shieldy", "any case");
});

test("short or ambiguous names don't pick a directory by accident", () => {
  assert.equal(namedDirectory("the api returns 500", projects), undefined, "short names need 'in api'");
  assert.equal(namedDirectory("fix the web form", projects), undefined);
  assert.equal(namedDirectory("compare shieldy and agent-dock", projects), undefined, "two named: ask");
  assert.equal(namedDirectory("copy the auth from shieldy into web", projects), undefined, "two said explicitly: ask");
  assert.equal(namedDirectory("copy shieldy's auth into web", projects), "web", "said explicitly beats a bare mention");
  assert.equal(namedDirectory("update shieldy-v2", projects), undefined, "part of a longer name");
  assert.equal(namedDirectory("open docs.md", projects), undefined, "a file, not the folder");
  assert.equal(namedDirectory("write the docs", projects), "docs", "a whole word of four letters or more counts");
});

test("an answer is a name, a sentence naming one, or 'new …'", () => {
  assert.deepEqual(readDirectoryAnswer("web", projects), { project: "web" });
  assert.deepEqual(readDirectoryAnswer("`API`.", projects), { project: "api" });
  assert.deepEqual(readDirectoryAnswer("work in shieldy", projects), { project: "shieldy" });
  assert.deepEqual(readDirectoryAnswer("the web one", projects), { project: "web" });
  assert.deepEqual(readDirectoryAnswer("new my-app", projects), { create: "my-app" });
  assert.deepEqual(readDirectoryAnswer("new directory called scratch", projects), { create: "scratch" });
  assert.equal(readDirectoryAnswer("the one with the css", projects), undefined);
  for (const none of ["none", "None.", "no repo", "doesn't matter", "n/a"]) assert.deepEqual(readDirectoryAnswer(none, projects, false), { project: ".none" }, none);
  assert.equal(readDirectoryAnswer("the web one", projects, false), undefined, "strictly, only a bare name counts");
  assert.equal(readDirectoryAnswer("fix the bug in web", projects, false), undefined, "a mention naming a directory may be a new request");
});

test("a new thread goes where the agent's latest threads agree, and nowhere if they don't", () => {
  assert.equal(recentDirectory(["web", "web", "web", "api"], projects), "web", "only the latest three count");
  assert.equal(recentDirectory([null, "web"], projects), "web");
  assert.equal(recentDirectory(["web", "api"], projects), undefined);
  assert.equal(recentDirectory(["gone"], projects), undefined, "a directory that no longer exists");
  assert.equal(recentDirectory([], projects), undefined);
});

test("the question lists the directories most recently changed first, and how to skip it next time", () => {
  const many = Array.from({ length: 15 }, (_, index) => `repo${index}`);
  const text = directoryQuestion("Codex", many, "@kpan");
  assert.match(text, /^Which directory should \*\*Codex\*\* work in\? Reply with its name, `none` if this doesn't need one, or `new my-app` for a new one\./);
  assert.match(text, /`repo0`, .*`repo11`, and 3 more\./);
  assert.match(text, /"@kpan fix the login bug in repo0"/);
  assert.match(directoryQuestion("Codex", [], "@kpan"), /There are no directories yet\./);
});
