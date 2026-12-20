import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acceptInvite, inviteToRepo, Projects } from "../src/projects.js";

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

test("a new directory starts with a commit, and only a directory made here goes on GitHub, privately", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  const projects = new Projects(root);
  const made = projects.create("game") as { path: string };
  assert.equal(spawnSync("git", ["rev-list", "--count", "HEAD"], { cwd: made.path, encoding: "utf8" }).stdout.trim(), "1", "agents can branch off it");
  const ran: string[][] = [];
  const published = await projects.publish("game", async (command, args) => {
    ran.push([command, ...args]);
    spawnSync("git", ["remote", "add", "origin", "https://github.com/amy/game.git"], { cwd: made.path });
  });
  assert.deepEqual(published, { repo: "amy/game" });
  assert.deepEqual(ran, [["gh", "repo", "create", "game", "--private", "--source", made.path, "--remote", "origin", "--push"]]);

  mkdirSync(join(root, "mine"));
  spawnSync("git", ["init", "-q"], { cwd: join(root, "mine") });
  assert.equal(await projects.publish("mine", async () => assert.fail("someone's own code stays put")), undefined);
  projects.create("taken-name");
  assert.match(String(await projects.publish("taken-name", async () => Promise.reject(Object.assign(new Error("x"), { stderr: "Name already exists on this account" })))), /Couldn't put `taken-name` on GitHub: Name already exists/);
});

test("a clone that fails takes a waiting invite to that repo and tries again; invites check what they're given", async () => {
  const root = mkdtempSync(join(tmpdir(), "projects-"));
  const tries: string[] = [];
  const accepted: string[] = [];
  const clone = (repo: string, invited: boolean) =>
    new Projects(root).clone(repo, async (_command, args) => {
      tries.push(args[2]!);
      if (!accepted.includes(repo)) throw Object.assign(new Error("x"), { stderr: "not found" });
      mkdirSync(args[3]!);
    }, async (wanted) => invited && (accepted.push(wanted), true));
  assert.deepEqual(await clone("amy/fresh", true), { name: "fresh", path: join(root, "fresh") });
  assert.deepEqual(tries, ["amy/fresh", "amy/fresh"]);
  assert.match(String(await clone("amy/other", false)), /Couldn't clone `amy\/other`: not found/);

  const calls: string[][] = [];
  const gh = async (args: string[]) => {
    calls.push(args);
    return args[1] === "user/repository_invitations" ? JSON.stringify([{ id: 7, repository: { full_name: "someone/else" } }, { id: 8, repository: { full_name: "Amy/Fresh" } }]) : "";
  };
  assert.equal(await acceptInvite("amy/fresh", gh), true);
  assert.deepEqual(calls.at(-1), ["api", "-X", "PATCH", "user/repository_invitations/8"], "only that repo's invite");
  assert.equal(await acceptInvite("amy/none", gh), false);
  assert.equal(await inviteToRepo("amy/fresh", "nic-gh", gh), true);
  assert.deepEqual(calls.at(-1), ["api", "-X", "PUT", "repos/amy/fresh/collaborators/nic-gh", "-f", "permission=push"]);
  const before = calls.length;
  assert.equal(await inviteToRepo("amy/fresh", "../../orgs/x", gh), false);
  assert.equal(await inviteToRepo("not a repo", "nic", gh), false);
  assert.equal(calls.length, before, "nothing odd reaches GitHub");
});
