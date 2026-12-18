import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { trackChanges } from "../src/changes.js";

/** A repository with one commit from a while ago, and ways to change it as an agent or a teammate would. */
function repo() {
  const path = mkdtempSync(join(tmpdir(), "agentdock-"));
  const git = (args: string[], at?: string) =>
    execFileSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { env: { ...process.env, ...(at ? { GIT_COMMITTER_DATE: at } : {}) }, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  const write = (name: string, ...lines: string[]) => writeFileSync(join(path, name), lines.map((line) => `${line}\n`).join(""));
  const commit = (message: string, at?: string) => (git(["add", "-A"]), git(["commit", "-q", "-m", message], at));
  git(["init", "-q", "-b", "main"]);
  write("app.ts", "one", "two", "three");
  commit("first", "2026-01-01T00:00:00Z");
  /** Stands in for a push: GitHub has the branch as it is now. */
  const push = (name: string) => {
    if (!git(["remote"])) git(["remote", "add", "origin", "https://someone:made-up@github.com/nova/web.git"]);
    git(["update-ref", `refs/remotes/origin/${name}`, "HEAD"]);
  };
  return { path, git, write, commit, push };
}

test("counts what a turn changed, committed or not, and not what was there before", async () => {
  const r = repo();
  r.write("app.ts", "one", "two", "three", "the owner's own edit");
  r.write("notes.txt", "the owner's own file");
  const changed = await trackChanges(r.path);
  r.write("new.ts", "a", "b");
  r.write("app.ts", "one", "2", "three", "the owner's own edit");
  assert.deepEqual(await changed!(), { files: 2, added: 3, removed: 1, branch: "main", state: "not committed" });

  const next = await trackChanges(r.path);
  r.write("new.ts", "a");
  r.git(["add", "new.ts"]);
  r.git(["commit", "-q", "-m", "only this", "new.ts"]);
  assert.deepEqual(await next!(), { files: 1, added: 0, removed: 1, branch: "main", state: "not pushed" }, "the owner's edits are still uncommitted, but the turn's aren't");
});

test("nothing changed, or nothing to compare, says nothing", async () => {
  const r = repo();
  r.write("draft.txt", "there already");
  assert.equal(await (await trackChanges(r.path))!(), undefined);
  assert.equal(await trackChanges(mkdtempSync(join(tmpdir(), "agentdock-"))), undefined, "not a repository");
  const gone = await trackChanges(r.path);
  rmSync(r.path, { recursive: true });
  assert.equal(await gone!(), undefined, "a folder the agent deleted");
});

test("a new repository's first files count", async () => {
  const path = mkdtempSync(join(tmpdir(), "agentdock-"));
  execFileSync("git", ["-C", path, "init", "-q", "-b", "main"]);
  const changed = await trackChanges(path);
  writeFileSync(join(path, "a.txt"), "a\n");
  assert.deepEqual(await changed!(), { files: 1, added: 1, removed: 0, branch: "main", state: "not committed" });
});

test("pushed work links to its branch, also when that has another name, and without the login in the remote", async () => {
  const r = repo();
  r.push("main");
  const changed = await trackChanges(r.path);
  r.git(["checkout", "-q", "-b", "fix/login#2"]);
  r.write("app.ts", "one", "two");
  r.commit("fix");
  const unpushed = await trackChanges(r.path);
  r.push("fix/login#2");
  r.push("also-here");
  assert.deepEqual(await changed!(), { files: 1, added: 0, removed: 1, branch: "fix/login#2", state: "pushed", url: "https://github.com/nova/web/tree/fix/login%232" });
  r.write("app.ts", "one");
  r.commit("more");
  r.push("agentdock/123");
  assert.equal((await unpushed!())?.url, "https://github.com/nova/web/tree/agentdock/123");
  const last = await trackChanges(r.path);
  r.write("app.ts", "1");
  r.commit("not sent yet");
  assert.deepEqual(await last!(), { files: 1, added: 1, removed: 1, branch: "fix/login#2", state: "not pushed" });
});

test("a teammate's older work that the turn pulled isn't counted as its own", async () => {
  const r = repo();
  r.git(["checkout", "-q", "-b", "teammate"]);
  r.write("big.ts", ...Array.from({ length: 50 }, (_, line) => `line ${line}`));
  r.commit("teammate's", "2026-01-02T00:00:00Z");
  r.git(["checkout", "-q", "main"]);
  const onlyPulled = await trackChanges(r.path);
  const changed = await trackChanges(r.path);
  r.git(["merge", "-q", "--ff-only", "teammate"]);
  assert.equal(await onlyPulled!(), undefined);
  r.write("app.ts", "one", "two", "three", "four");
  r.commit("its own");
  assert.deepEqual(await changed!(), { files: 1, added: 1, removed: 0, branch: "main", state: "not pushed" });

  // With edits already in the folder the two can't be told apart, so it says nothing rather than a wrong number.
  r.git(["checkout", "-q", "-b", "side", "HEAD~2"]);
  r.write("draft.txt", "the owner's");
  const unsure = await trackChanges(r.path);
  r.git(["merge", "-q", "--ff-only", "teammate"]);
  assert.equal(await unsure!(), undefined);
});

test("rewriting the last commit still counts only what the turn changed", async () => {
  const r = repo();
  r.write("app.ts", "one", "two", "three", "four");
  r.commit("second", "2026-01-02T00:00:00Z");
  const changed = await trackChanges(r.path);
  r.write("app.ts", "one", "two", "three", "four", "five");
  r.git(["commit", "-q", "-a", "--amend", "-m", "second, better"]);
  assert.deepEqual(await changed!(), { files: 1, added: 1, removed: 0, branch: "main", state: "not pushed" });
});

test("looking leaves the repository as it was: nothing staged, nothing stored, no temporary folder", async (t) => {
  const r = repo();
  r.write("secret.env", "made-up");
  const objects = () => r.git(["count-objects"]);
  // A temporary folder of this test's own, since a bot running on this machine uses the shared one.
  const usual = process.env.TMPDIR;
  const temp = (process.env.TMPDIR = mkdtempSync(join(tmpdir(), "agentdock-")));
  t.after(() => void (usual === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = usual)));
  const temps = () => readdirSync(temp).length;
  const before = [r.git(["status", "--porcelain"]), objects(), temps()];
  const changed = await trackChanges(r.path);
  mkdirSync(join(r.path, "src"));
  r.write("src/a.ts", "a");
  await changed!();
  rmSync(join(r.path, "src"), { recursive: true });
  assert.deepEqual([r.git(["status", "--porcelain"]), objects(), temps()], before);
});
