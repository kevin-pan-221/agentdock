import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store, type Agent } from "../src/store.js";

const agent: Agent = { id: "d1:codex", deviceId: "d1", ownerId: "amy", provider: "codex", name: "amy's Codex", roleId: "r1", shared: false, usersRoleId: null, permission: "ask", model: null };

test("machines, agents and per-thread sessions round-trip", () => {
  const store = new Store(":memory:");
  store.createDevice({ id: "d1", ownerId: "amy", label: "laptop", tokenHash: "h" });
  assert.equal(store.deviceByTokenHash("h")?.id, "d1");
  store.saveAgent(agent);
  store.saveAgent({ ...agent, shared: true });
  assert.deepEqual(store.agentByRole("r1"), { ...agent, shared: true });
  assert.deepEqual(store.agentsForDevice("d1").map((saved) => saved.name), ["amy's Codex"]);

  store.saveSession({ threadId: "t", agentId: agent.id, project: "api", sessionId: null, status: "working", seenMessageId: "5" });
  assert.equal(store.interruptedSessions().length, 1);
  store.saveSession({ threadId: "t", agentId: agent.id, project: "api", sessionId: "s1", status: "done", seenMessageId: "9" });
  assert.deepEqual(store.session("t", agent.id)?.sessionId, "s1");
  assert.equal(store.interruptedSessions().length, 0);

  store.removeAgent(agent.id);
  assert.equal(store.sessions("t").length, 0);
  store.removeDevice("d1");
  assert.equal(store.deviceByTokenHash("h"), undefined);
  store.close();
});

test("a database from an earlier version keeps its settings and drops the old task tables", () => {
  const file = join(mkdtempSync(join(tmpdir(), "store-")), "state.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE workspaces (alias TEXT PRIMARY KEY, path TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE tasks (thread_id TEXT PRIMARY KEY, provider TEXT NOT NULL, workspace TEXT NOT NULL);
    INSERT INTO settings VALUES ('tasksChannelId', '123');
  `);
  old.close();
  const store = new Store(file);
  assert.equal(store.setting("tasksChannelId"), "123");
  store.saveAgent(agent);
  store.close();
  const again = new Store(file);
  assert.equal(again.agent(agent.id)?.name, "amy's Codex", "reopening keeps the new tables");
  again.close();
});

test("an agents table from before per-person sharing gains the users role column", () => {
  const file = join(mkdtempSync(join(tmpdir(), "store-")), "state.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, owner_id TEXT NOT NULL, provider TEXT NOT NULL,
    name TEXT NOT NULL, role_id TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0);
    INSERT INTO agents VALUES ('local:claude', 'local', 'kevin', 'claude', 'kevin''s Claude', 'r', 0);`);
  old.close();
  const store = new Store(file);
  assert.equal(store.agent("local:claude")?.usersRoleId, null);
  assert.equal(store.agent("local:claude")?.permission, "ask");
  store.saveAgent({ ...store.agent("local:claude")!, usersRoleId: "u" });
  assert.equal(store.agent("local:claude")?.usersRoleId, "u");
  store.close();
});
