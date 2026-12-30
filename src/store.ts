import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EFFORTS, type Effort, type Provider } from "./agents/types.js";

export interface Agent {
  /** The provider's name; a bot has at most one agent of each kind. */
  id: string;
  ownerId: string;
  provider: Provider;
  /** Shown in replies, e.g. "Claude Code". */
  name: string;
  /** The model its owner picked; null for the agent's own default. */
  model: string | null;
}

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
  owner_id: string;
  provider: Provider;
  name: string;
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
  ownerId: row.owner_id,
  provider: row.provider,
  name: row.name,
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

/** The setting that's "1" when agents' browser screenshots show on their cards. */
export const SCREENSHOTS_SETTING = "screenshots";

/** Local state: settings, this bot's agents, each agent's work per thread, and (for the central bot) alert hooks. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    // Tables from the earlier relay design don't carry over: agents were tied to machines and roles.
    this.db.exec("DROP TABLE IF EXISTS tasks; DROP TABLE IF EXISTS workspaces; DROP TABLE IF EXISTS access; DROP TABLE IF EXISTS devices; DROP TABLE IF EXISTS agent_shares;");
    const columns = this.db.prepare("SELECT name FROM pragma_table_info('agents')").all() as { name: string }[];
    if (columns.some((column) => column.name === "device_id")) this.db.exec("DROP TABLE agents; DROP TABLE IF EXISTS sessions;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alert_hooks (repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL, channel_id TEXT);
      CREATE TABLE IF NOT EXISTS alert_watches (repo TEXT PRIMARY KEY, last_event_id TEXT, channel_id TEXT);
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        name TEXT NOT NULL,
        permission TEXT NOT NULL DEFAULT 'ask',
        model TEXT
      );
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
    // Alerts used to go to one #alerts channel; now each remembers the channel it was set up in.
    for (const table of ["alert_hooks", "alert_watches"]) {
      const columns = this.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[];
      if (!columns.some((column) => column.name === "channel_id")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN channel_id TEXT`);
    }
  }

  close() {
    this.db.close();
  }

  setting(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  settingsStartingWith(prefix: string): { key: string; value: string }[] {
    return this.db.prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?) = ? ORDER BY key").all(prefix.length, prefix) as {
      key: string;
      value: string;
    }[];
  }

  deleteSetting(key: string) {
    this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  }

  /** Whether the owner turned this agent off. It keeps its setup, sessions and @name meanwhile. */
  agentOff(agentId: string): boolean {
    return this.setting(`off:${agentId}`) === "1";
  }

  setAgentOff(agentId: string, off: boolean) {
    if (off) this.setSetting(`off:${agentId}`, "1");
    else this.deleteSetting(`off:${agentId}`);
  }

  /** The effort the owner picked for this agent; undefined for its CLI's default. */
  agentEffort(agentId: string): Effort | undefined {
    const saved = this.setting(`effort:${agentId}`);
    return EFFORTS.find((effort) => effort === saved);
  }

  setAgentEffort(agentId: string, effort: Effort | undefined) {
    if (effort) this.setSetting(`effort:${agentId}`, effort);
    else this.deleteSetting(`effort:${agentId}`);
  }

  /** What the owner says this agent is good at; undefined when they haven't. */
  agentStrengths(agentId: string): string | undefined {
    return this.setting(`strengths:${agentId}`);
  }

  setAgentStrengths(agentId: string, strengths: string) {
    if (strengths) this.setSetting(`strengths:${agentId}`, strengths);
    else this.deleteSetting(`strengths:${agentId}`);
  }

  setSetting(key: string, value: string) {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  saveAgent(agent: Agent) {
    this.db
      .prepare(
        `INSERT INTO agents (id, owner_id, provider, name, model) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET owner_id = excluded.owner_id, name = excluded.name, model = excluded.model`,
      )
      .run(agent.id, agent.ownerId, agent.provider, agent.name, agent.model);
  }

  agent(id: string): Agent | undefined {
    const row = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as AgentRow | undefined;
    return row && toAgent(row);
  }

  agents(): Agent[] {
    return (this.db.prepare("SELECT * FROM agents ORDER BY name").all() as unknown as AgentRow[]).map(toAgent);
  }

  removeAgent(id: string) {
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

  setAlertHook(repo: string, hookId: number, channelId: string) {
    this.db
      .prepare(
        "INSERT INTO alert_hooks (repo, hook_id, channel_id) VALUES (?, ?, ?) ON CONFLICT(repo) DO UPDATE SET hook_id = excluded.hook_id, channel_id = excluded.channel_id",
      )
      .run(repo, hookId, channelId);
  }

  alertHook(repo: string): number | undefined {
    const row = this.db.prepare("SELECT hook_id FROM alert_hooks WHERE repo = ?").get(repo) as { hook_id: number } | undefined;
    return row?.hook_id;
  }

  removeAlertHook(repo: string) {
    this.db.prepare("DELETE FROM alert_hooks WHERE repo = ?").run(repo);
  }

  /**
   * Repos the bot polls because it couldn't add a webhook; the cursor is the newest event already
   * posted. Leaving out `channelId` keeps the channel it already has.
   */
  watchRepo(repo: string, lastEventId: string | null, channelId?: string) {
    this.db
      .prepare(
        `INSERT INTO alert_watches (repo, last_event_id, channel_id) VALUES (?, ?, ?)
         ON CONFLICT(repo) DO UPDATE SET last_event_id = excluded.last_event_id, channel_id = COALESCE(excluded.channel_id, channel_id)`,
      )
      .run(repo, lastEventId, channelId ?? null);
  }

  watchedRepos(): { repo: string; lastEventId: string | null; channelId: string | null }[] {
    return (
      this.db.prepare("SELECT repo, last_event_id, channel_id FROM alert_watches ORDER BY repo").all() as {
        repo: string;
        last_event_id: string | null;
        channel_id: string | null;
      }[]
    ).map((row) => ({ repo: row.repo, lastEventId: row.last_event_id, channelId: row.channel_id }));
  }

  unwatchRepo(repo: string): boolean {
    return this.db.prepare("DELETE FROM alert_watches WHERE repo = ?").run(repo).changes > 0;
  }

  alertRepos(): { repo: string; channelId: string | null }[] {
    return (this.db.prepare("SELECT repo, channel_id FROM alert_hooks ORDER BY repo").all() as { repo: string; channel_id: string | null }[]).map((row) => ({
      repo: row.repo,
      channelId: row.channel_id,
    }));
  }

}
