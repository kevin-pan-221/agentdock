import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Projects } from "../src/projects.js";

test("projects are the visible folders inside the root, newest first, and nothing else", () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  const outside = mkdtempSync(join(tmpdir(), "outside-"));
  for (const name of ["old", "new", ".hidden"]) mkdirSync(join(root, name));
  writeFileSync(join(root, "notes.txt"), "");
  symlinkSync(outside, join(root, "escape"));
  utimesSync(join(root, "old"), new Date(2020, 0, 1), new Date(2020, 0, 1));

  const projects = new Projects(root);
  assert.deepEqual(projects.list().map((project) => project.name), ["new", "old"]);
  assert.equal(projects.get("old")?.path, join(root, "old"));
  for (const name of [".hidden", "notes.txt", "escape", "..", "../old", "old/../new", ""]) assert.equal(projects.get(name), undefined, name);
});

test("without a projects folder, the bot's own folder is the only project", () => {
  const projects = new Projects(undefined, "/code/agent-discord");
  assert.deepEqual(projects.list(), [{ name: "agent-discord", path: "/code/agent-discord" }]);
  assert.equal(projects.get("other"), undefined);
});
