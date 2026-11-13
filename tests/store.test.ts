import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/store.js";

test("workspaces and tasks round-trip", () => {
  const store = new Store(":memory:");
  store.setWorkspace({ alias: "api", path: "/code/api" });
  store.setWorkspace({ alias: "api", path: "/code/api2" });
  assert.deepEqual(store.workspaces(), [{ alias: "api", path: "/code/api2" }]);
  assert.equal(store.removeWorkspace("nope"), false);

  store.createTask({ threadId: "t", provider: "codex", workspace: "api", ownerId: "1", title: "Fix it" });
  assert.deepEqual(store.interruptedTasks(), ["t"]);
  store.setTaskSession("t", "s1");
  store.setTaskStatus("t", "done");
  assert.equal(store.task("t")?.sessionId, "s1");
  assert.deepEqual(store.interruptedTasks(), []);
  store.close();
});
