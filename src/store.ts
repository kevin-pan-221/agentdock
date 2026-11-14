import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Provider } from "./agents/types.js";

/** AgentDock's own machine; its agents run in-process, so it has no token. */
export const LOCAL_DEVICE = "local";

export interface Device {
  id: string;
  ownerId: string;
  label: string;
}

export interface Agent {
  /** `<device>:<provider>`; one agent per provider per machine. */
  id: string;
  deviceId: string;
  ownerId: string;
  provider: Provider;
  /** What people type after @, e.g. "amy's Codex". */
  name: string;
  /** The mentionable role that stands in for the agent. */
  roleId: string;
  /** Whether everyone with the AgentDock User role may ping it. */
  shared: boolean;
  /** A role whose members may ping it; made the first time its owner shares with someone. */
  usersRoleId: string | null;
  permission: PermissionLevel;
  /** The model its owner picked; null for the agent's own default. */
  model: string | null;
}

/**
 * How much an agent may do without asking its owner, when its owner pinged it: `ask` approves
 * every command and edit, `edits` lets file changes through, `full` lets everything through.
 */
export type PermissionLevel = "ask" | "edits" | "full";

/** `new` sessions are still choosing a project and haven't run yet. */
export type SessionStatus = "new" | "working" | "waiting" | "done" | "stopped" | "failed";

/** One agent's work in one thread. */
export interface Session {
  threadId: string;
  agentId: string;
  project: string | null;
  /** The agent's own session ID, so follow-ups continue the same conversation. */
  sessionId: string | null;
  status: SessionStatus;
  /** The newest thread message this agent has been shown, so later pings only add what's new. */
  seenMessageId: string | null;
}

export interface Thread {
  threadId: string;
  ownerId: string;
}

interface AgentRow {
  id: string;
  device_id: string;
  owner_id: string;
  provider: Provider;
  name: string;
  role_id: string;
  shared: number;
  users_role_id: string | null;
  permission: PermissionLevel;
  model: string | null;
}

interface SessionRow {
  thread_id: string;
  agent_id: string;
  project: string | null;
  session_id: string | null;
  status: SessionStatus;
  seen_message_id: string | null;
}

const toAgent = (row: AgentRow): Agent => ({
  id: row.id,
  deviceId: row.device_id,
  ownerId: row.owner_id,
  provider: row.provider,
  name: row.name,
  roleId: row.role_id,
  shared: row.shared === 1,
  usersRoleId: row.users_role_id,
  permission: row.permission,
  model: row.model,
});

const toSession = (row: SessionRow): Session => ({
  threadId: row.thread_id,
  agentId: row.agent_id,
  project: row.project,
  sessionId: row.session_id,
  status: row.status,
  seenMessageId: row.seen_message_id,
});

/** Local state: setup IDs, connected machines and their agents, each agent's work per thread, and alert hooks. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    // Earlier versions kept workspaces, grants, and one agent per task; none of it carries over to
    // connected agents, so those tables are dropped. Saved channel and role IDs are kept.
    this.db.exec("DROP TABLE IF EXISTS tasks; DROP TABLE IF EXISTS workspaces; DROP TABLE IF EXISTS access;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alert_hooks (repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS alert_watches (repo TEXT PRIMARY KEY, last_event_id TEXT);
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        name TEXT NOT NULL,
        role_id TEXT NOT NULL,
        shared INTEGER NOT NULL DEFAULT 0,
        users_role_id TEXT,
        permission TEXT NOT NULL DEFAULT 'ask',
        model TEXT
      );
      CREATE TABLE IF NOT EXISTS agent_shares (agent_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (agent_id, user_id));
      CREATE TABLE IF NOT EXISTS threads (thread_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (
        thread_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        project TEXT,
        session_id TEXT,
        status TEXT NOT NULL,
        seen_message_id TEXT,
        PRIMARY KEY (thread_id, agent_id)
      );
    `);
    this.addMissingColumns();
  }

  close() {
    this.db.close();
  }

  private addMissingColumns() {
    const columns = (this.db.prepare("SELECT name FROM pragma_table_info('agents')").all() as { name: string }[]).map(
      (column) => column.name,
    );
    if (!columns.includes("users_role_id")) this.db.exec("ALTER TABLE agents ADD COLUMN users_role_id TEXT");
    if (!columns.includes("permission")) this.db.exec("ALTER TABLE agents ADD COLUMN permission TEXT NOT NULL DEFAULT 'ask'");
    if (!columns.includes("model")) this.db.exec("ALTER TABLE agents ADD COLUMN model TEXT");
  }

  setting(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string) {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  createDevice(device: Device & { tokenHash: string }) {
    this.db
      .prepare("INSERT INTO devices (id, owner_id, label, token_hash) VALUES (?, ?, ?, ?)")
      .run(device.id, device.ownerId, device.label, device.tokenHash);
  }

  deviceByTokenHash(tokenHash: string): Device | undefined {
    const row = this.db.prepare("SELECT id, owner_id, label FROM devices WHERE token_hash = ?").get(tokenHash) as
      | { id: string; owner_id: string; label: string }
      | undefined;
    return row && { id: row.id, ownerId: row.owner_id, label: row.label };
  }

  device(id: string): Device | undefined {
    const row = this.db.prepare("SELECT id, owner_id, label FROM devices WHERE id = ?").get(id) as
      | { id: string; owner_id: string; label: string }
      | undefined;
    return row && { id: row.id, ownerId: row.owner_id, label: row.label };
  }

  /** Forgets a machine: its token stops working. */
  removeDevice(id: string) {
    this.db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  }

  saveAgent(agent: Agent) {
    this.db
      .prepare(
        `INSERT INTO agents (id, device_id, owner_id, provider, name, role_id, shared, users_role_id, permission, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, role_id = excluded.role_id, shared = excluded.shared,
           users_role_id = excluded.users_role_id, permission = excluded.permission, model = excluded.model`,
      )
      .run(
        agent.id,
        agent.deviceId,
        agent.ownerId,
        agent.provider,
        agent.name,
        agent.roleId,
        agent.shared ? 1 : 0,
        agent.usersRoleId,
        agent.permission,
        agent.model,
      );
  }

  agent(id: string): Agent | undefined {
    const row = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as AgentRow | undefined;
    return row && toAgent(row);
  }

  agentByRole(roleId: string): Agent | undefined {
    const row = this.db.prepare("SELECT * FROM agents WHERE role_id = ?").get(roleId) as AgentRow | undefined;
    return row && toAgent(row);
  }

  agents(): Agent[] {
    return (this.db.prepare("SELECT * FROM agents ORDER BY name").all() as unknown as AgentRow[]).map(toAgent);
  }

  agentsForDevice(deviceId: string): Agent[] {
    return (this.db.prepare("SELECT * FROM agents WHERE device_id = ? ORDER BY name").all(deviceId) as unknown as AgentRow[]).map(
      toAgent,
    );
  }

  /** People an agent was shared with through AgentDock (its users role is what grants access). */
  shares(agentId: string): string[] {
    return (this.db.prepare("SELECT user_id FROM agent_shares WHERE agent_id = ? ORDER BY user_id").all(agentId) as { user_id: string }[]).map(
      (row) => row.user_id,
    );
  }

  setShared(agentId: string, userId: string, shared: boolean) {
    if (shared) this.db.prepare("INSERT OR IGNORE INTO agent_shares (agent_id, user_id) VALUES (?, ?)").run(agentId, userId);
    else this.db.prepare("DELETE FROM agent_shares WHERE agent_id = ? AND user_id = ?").run(agentId, userId);
  }

  removeAgent(id: string) {
    this.db.prepare("DELETE FROM agent_shares WHERE agent_id = ?").run(id);
    this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE agent_id = ?").run(id);
  }

  createThread(thread: Thread) {
    this.db.prepare("INSERT OR IGNORE INTO threads (thread_id, owner_id) VALUES (?, ?)").run(thread.threadId, thread.ownerId);
  }

  thread(threadId: string): Thread | undefined {
    const row = this.db.prepare("SELECT thread_id, owner_id FROM threads WHERE thread_id = ?").get(threadId) as
      | { thread_id: string; owner_id: string }
      | undefined;
    return row && { threadId: row.thread_id, ownerId: row.owner_id };
  }

  session(threadId: string, agentId: string): Session | undefined {
    const row = this.db.prepare("SELECT * FROM sessions WHERE thread_id = ? AND agent_id = ?").get(threadId, agentId) as
      | SessionRow
      | undefined;
    return row && toSession(row);
  }

  /** Every thread an agent has worked in, newest thread first. */
  sessionsForAgent(agentId: string): Session[] {
    return (
      this.db.prepare("SELECT * FROM sessions WHERE agent_id = ? ORDER BY CAST(thread_id AS INTEGER) DESC").all(agentId) as unknown as SessionRow[]
    ).map(toSession);
  }

  sessions(threadId: string): Session[] {
    return (this.db.prepare("SELECT * FROM sessions WHERE thread_id = ?").all(threadId) as unknown as SessionRow[]).map(toSession);
  }

  saveSession(session: Session) {
    this.db
      .prepare(
        `INSERT INTO sessions (thread_id, agent_id, project, session_id, status, seen_message_id) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, agent_id) DO UPDATE SET project = excluded.project, session_id = excluded.session_id,
           status = excluded.status, seen_message_id = excluded.seen_message_id`,
      )
      .run(session.threadId, session.agentId, session.project, session.sessionId, session.status, session.seenMessageId);
  }

  /** Sessions that were mid-turn when AgentDock last stopped. */
  interruptedSessions(): Session[] {
    return (this.db.prepare("SELECT * FROM sessions WHERE status IN ('working', 'waiting')").all() as unknown as SessionRow[]).map(
      toSession,
    );
  }

  setAlertHook(repo: string, hookId: number) {
    this.db
      .prepare("INSERT INTO alert_hooks (repo, hook_id) VALUES (?, ?) ON CONFLICT(repo) DO UPDATE SET hook_id = excluded.hook_id")
      .run(repo, hookId);
  }

  alertHook(repo: string): number | undefined {
    const row = this.db.prepare("SELECT hook_id FROM alert_hooks WHERE repo = ?").get(repo) as { hook_id: number } | undefined;
    return row?.hook_id;
  }

  removeAlertHook(repo: string) {
    this.db.prepare("DELETE FROM alert_hooks WHERE repo = ?").run(repo);
  }

  /** Repos AgentDock polls because it couldn't add a webhook; the cursor is the newest event already posted. */
  watchRepo(repo: string, lastEventId: string | null) {
    this.db
      .prepare("INSERT INTO alert_watches (repo, last_event_id) VALUES (?, ?) ON CONFLICT(repo) DO UPDATE SET last_event_id = excluded.last_event_id")
      .run(repo, lastEventId);
  }

  watchedRepos(): { repo: string; lastEventId: string | null }[] {
    return (this.db.prepare("SELECT repo, last_event_id FROM alert_watches ORDER BY repo").all() as { repo: string; last_event_id: string | null }[]).map(
      (row) => ({ repo: row.repo, lastEventId: row.last_event_id }),
    );
  }

  unwatchRepo(repo: string): boolean {
    return this.db.prepare("DELETE FROM alert_watches WHERE repo = ?").run(repo).changes > 0;
  }

  alertRepos(): string[] {
    return (this.db.prepare("SELECT repo FROM alert_hooks ORDER BY repo").all() as { repo: string }[]).map((row) => row.repo);
  }
}
