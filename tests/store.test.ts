import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/store.js";

test("tasks start new, then keep their setup, session and status", () => {
  const store = new Store(":memory:");
  store.createTask({ threadId: "t", provider: "claude", project: null, ownerId: "1", title: "New task" });
  assert.equal(store.task("t")?.status, "new");
  assert.deepEqual(store.interruptedTasks(), [], "a task that hasn't started isn't interrupted");

  store.setTaskSetup("t", { provider: "codex", project: "api" });
  store.setTaskCard("t", "card");
  store.setTaskStatus("t", "working");
  assert.deepEqual(store.interruptedTasks(), ["t"]);
  store.setTaskSession("t", "s1");
  store.setTaskStatus("t", "done");
  assert.deepEqual(store.task("t"), {
    threadId: "t", provider: "codex", project: "api", ownerId: "1", sessionId: "s1", status: "done", title: "New task", cardId: "card",
  });
  assert.deepEqual(store.interruptedTasks(), []);
  store.close();
});

test("a database from the first version is upgraded, keeping its settings", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const file = join(mkdtempSync(join(tmpdir(), "store-")), "state.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE workspaces (alias TEXT PRIMARY KEY, path TEXT NOT NULL);
    CREATE TABLE access (user_id TEXT PRIMARY KEY);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE tasks (thread_id TEXT PRIMARY KEY, provider TEXT NOT NULL, workspace TEXT NOT NULL,
      owner_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL, title TEXT NOT NULL);
    INSERT INTO settings VALUES ('tasksChannelId', '123');
    INSERT INTO tasks VALUES ('old', 'claude', 'api', '1', NULL, 'working', 'Old');
  `);
  old.close();

  const store = new Store(file);
  assert.equal(store.setting("tasksChannelId"), "123");
  assert.equal(store.task("old"), undefined);
  store.createTask({ threadId: "t", provider: "claude", project: "api", ownerId: "1", title: "New" });
  assert.equal(store.task("t")?.project, "api");
  store.close();
  // Opening it again leaves the new tables alone.
  const again = new Store(file);
  assert.equal(again.task("t")?.title, "New");
  again.close();
});
