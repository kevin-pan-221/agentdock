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

test("new directories are made inside the root as git repos, with safe names only", async () => {
  const { existsSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  mkdirSync(join(root, "taken"));
  const projects = new Projects(root);
  const made = projects.create("new-app");
  assert.deepEqual(made, { name: "new-app", path: join(root, "new-app") });
  assert.ok(existsSync(join(root, "new-app", ".git")), "git init ran");
  assert.equal(projects.get("new-app")?.name, "new-app");
  for (const bad of ["../escape", ".hidden", "a/b", "", "with space"]) assert.equal(typeof projects.create(bad), "string", bad);
  assert.match(projects.create("taken") as string, /already/);
  assert.match(new Projects(undefined, root).create("x") as string, /single repo/);
});

test("a projects folder that is itself a git repo is the only directory, not its src and tests", () => {
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  for (const name of [".git", "src", "tests"]) mkdirSync(join(repo, name));
  const projects = new Projects(repo);
  const name = repo.split("/").at(-1)!;
  assert.deepEqual(projects.list(), [{ name, path: repo }]);
  assert.equal(projects.get("src"), undefined);
  assert.equal(projects.get(name)?.path, repo);
  assert.match(projects.create("x") as string, /single repo/);
});
