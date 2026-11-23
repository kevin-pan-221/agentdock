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

test("git repos are listed before other folders, and app bundles not at all", () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  for (const name of ["notes", "Visual Studio Code.app", "shieldy"]) mkdirSync(join(root, name));
  mkdirSync(join(root, "shieldy", ".git"));
  utimesSync(join(root, "notes"), new Date(), new Date(Date.now() + 60_000));
  assert.deepEqual(new Projects(root).list().map((project) => project.name), ["shieldy", "notes"], "the repo first though older; no .app");
  assert.equal(new Projects(root).get("Visual Studio Code.app"), undefined);
});

test("cloning copies a GitHub repo into the root under its name, with gh, else git", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  const ran: string[] = [];
  const cloned = await new Projects(root).clone("https://github.com/OpiusCorp/shieldy", async (command, args) => {
    ran.push(`${command} ${args.slice(0, 3).join(" ")}`);
    if (command === "gh") throw Object.assign(new Error("not found"), { code: "ENOENT" });
    mkdirSync(args.at(-1)!);
  });
  assert.deepEqual(cloned, { name: "shieldy", path: join(root, "shieldy") });
  assert.deepEqual(ran, ["gh repo clone OpiusCorp/shieldy", "git clone -q https://github.com/OpiusCorp/shieldy.git"]);
  assert.match(String(await new Projects(root).clone("OpiusCorp/shieldy", async () => {})), /already a `shieldy` here/);
  assert.match(String(await new Projects(root).clone("not a repo")), /owner\/name/);
  const failed = await new Projects(root).clone("amy/private", async (_command, args) => {
    mkdirSync(args[3]!, { recursive: true });
    throw Object.assign(new Error("exit 1"), { stderr: "GraphQL: Could not resolve to a Repository" });
  });
  assert.match(String(failed), /Couldn't clone `amy\/private`: GraphQL: Could not resolve to a Repository\. Check that this machine's GitHub login can see it/);
  assert.equal(new Projects(root).get("private"), undefined, "a failed clone leaves nothing behind");
});
