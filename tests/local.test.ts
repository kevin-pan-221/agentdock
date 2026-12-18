import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentRunner, TurnOptions } from "../src/agents/types.js";
import { LocalHost } from "../src/hosts/local.js";
import { Projects } from "../src/projects.js";

test("work that needs no directory runs in the scratch folder, made when first needed", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentdock-"));
  const scratch = join(home, "scratch");
  const cwds: string[] = [];
  const runner = { runTurn: async ({ cwd }: TurnOptions) => (cwds.push(cwd), { status: "completed" as const, sessionId: "s" }) } as unknown as AgentRunner;
  const host = new LocalHost({ codex: runner }, new Projects(join(home, "repos")), () => "full", scratch);
  const turn = { project: ".none", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: {} } as never;
  assert.equal((await host.runTurn("codex", turn)).status, "completed");
  assert.deepEqual(cwds, [scratch]);
  assert.ok(existsSync(scratch));
});

test("a thread's worktree is a branch of the repo, found again by its project name", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentdock-"));
  const repo = join(home, "repos", "api");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  mkdirSync(join(home, "repos", "notes"));
  const cwds: string[] = [];
  const runner = { runTurn: async ({ cwd }: TurnOptions) => (cwds.push(cwd), { status: "completed" as const, sessionId: "s" }) } as unknown as AgentRunner;
  const host = new LocalHost({ codex: runner }, new Projects(join(home, "repos")), () => "full", join(home, "scratch"), join(home, "worktrees"));
  const made = await host.worktree("api", "123");
  assert.deepEqual(made, { project: "api@123", branch: "agentdock/123" });
  assert.deepEqual(await host.worktree("api", "123"), made, "asking again reuses it");
  await host.runTurn("codex", { project: "api@123", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: {} } as never);
  assert.deepEqual(cwds, [join(home, "worktrees", "123", "api")]);
  assert.match(git("branch", "--list", "agentdock/123").toString(), /agentdock\/123/);
  assert.equal(await host.worktree("notes", "123"), "it isn't a git repository");

  writeFileSync(join(home, "worktrees", "123", "api", "draft.txt"), "not committed");
  assert.equal(await host.removeWorktree("api", "123"), "it has uncommitted changes");
  rmSync(join(home, "worktrees", "123", "api", "draft.txt"));
  assert.equal(await host.removeWorktree("api", "123"), undefined);
  assert.ok(!existsSync(join(home, "worktrees", "123")), "removed, folder and all");
  assert.match(git("branch", "--list", "agentdock/123").toString(), /agentdock\/123/, "the branch stays");
  assert.deepEqual(await host.worktree("api", "123"), made, "and brings it back at the same path");
  assert.ok(existsSync(join(home, "worktrees", "123", "api")));

  // One agent's, off the thread's worktree: it starts from that branch's last commit.
  execFileSync("git", ["-C", join(home, "worktrees", "123", "api"), "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "thread work"]);
  assert.deepEqual(await host.worktree("api", "123-claude", "api@123"), { project: "api@123-claude", branch: "agentdock/123-claude" });
  assert.equal(git("log", "-1", "--format=%s", "agentdock/123-claude").toString().trim(), "thread work");
  assert.equal(await host.worktree("api", "123-claude", "notes"), "there's nowhere to put one", "only from a copy of the same project");
  assert.equal(await host.worktree("api", "../123"), "there's nowhere to put one");
  assert.equal((await host.runTurn("codex", { project: "../x@123", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: {} } as never)).status, "failed");
});

test("a machine set to read only refuses every change itself, whatever Discord says", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentdock-"));
  const asked: string[] = [];
  const runner = {
    runTurn: async ({ ceiling, handlers }: TurnOptions) => {
      asked.push(`${ceiling}: ${await handlers.approve({ title: "Run a command", kind: "command", detail: "rm -rf ." }, new AbortController().signal)}`);
      return { status: "completed" as const, sessionId: "s" };
    },
  } as unknown as AgentRunner;
  for (const level of ["read", "ask"] as const) {
    const host = new LocalHost({ codex: runner }, new Projects(join(home, "repos")), () => level, join(home, "scratch"));
    await host.runTurn("codex", { project: ".none", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: { approve: async () => "allow" } } as never);
  }
  assert.deepEqual(asked, ["read: deny", "full: allow"]);
});

test("an agent this machine doesn't have, or a directory it can't make, says so", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentdock-"));
  const host = new LocalHost({}, new Projects(root), () => "full");
  const turn = await host.runTurn("codex", { project: "api", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: {} } as never);
  assert.equal(turn.status, "failed");
  assert.match(turn.error ?? "", /codex/);
  await assert.rejects(host.createProject("../escape"), Error);
  await assert.rejects(host.cloneProject("not a repo"), Error);
  assert.equal(await host.createProject("api"), "api");
  assert.deepEqual(await host.projects(), ["api"]);
});
