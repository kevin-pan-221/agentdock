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
