import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store, type Agent } from "../src/store.js";

const agent: Agent = { id: "codex", ownerId: "amy", provider: "codex", name: "Codex", permission: "ask", model: null };

test("agents and per-thread sessions round-trip", () => {
  const store = new Store(":memory:");
  store.saveAgent(agent);
  store.saveAgent({ ...agent, permission: "full", model: "gpt-6" });
  assert.deepEqual(store.agents(), [{ ...agent, permission: "full", model: "gpt-6" }]);

  store.saveSession({ threadId: "t", agentId: agent.id, project: "api", sessionId: null, status: "working", seenMessageId: "5" });
  assert.equal(store.interruptedSessions().length, 1);
  store.saveSession({ threadId: "t", agentId: agent.id, project: "api", sessionId: "s1", status: "done", seenMessageId: "9" });
  assert.equal(store.session("t", agent.id)?.sessionId, "s1");
  assert.equal(store.interruptedSessions().length, 0);
  assert.deepEqual(store.sessionsForAgent(agent.id).map((session) => session.threadId), ["t"]);

  store.removeAgent(agent.id);
  assert.equal(store.sessions("t").length, 0);
  store.close();
});

test("a database from the relay design keeps its settings and alert hooks, and starts agents afresh", () => {
  const file = join(mkdtempSync(join(tmpdir(), "store-")), "state.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE devices (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, label TEXT NOT NULL, token_hash TEXT NOT NULL);
    CREATE TABLE agents (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, owner_id TEXT NOT NULL, provider TEXT NOT NULL,
      name TEXT NOT NULL, role_id TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE sessions (thread_id TEXT NOT NULL, agent_id TEXT NOT NULL, project TEXT, session_id TEXT, status TEXT NOT NULL,
      seen_message_id TEXT, PRIMARY KEY (thread_id, agent_id));
    CREATE TABLE alert_hooks (repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL);
    INSERT INTO settings VALUES ('tasksChannelId', '123');
    INSERT INTO agents VALUES ('local:claude', 'local', 'kevin', 'claude', 'bub', 'r', 0);
    INSERT INTO alert_hooks VALUES ('octo/repo', 7);
  `);
  old.close();
  const store = new Store(file);
  assert.equal(store.setting("tasksChannelId"), "123");
  assert.equal(store.alertHook("octo/repo"), 7);
  assert.deepEqual(store.agents(), []);
  store.saveAgent(agent);
  store.close();
  const again = new Store(file);
  assert.equal(again.agent(agent.id)?.name, "Codex", "reopening keeps the new tables");
  again.close();
});
