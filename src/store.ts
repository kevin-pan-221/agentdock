import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Provider } from "./agents/types.js";

export interface Workspace {
  alias: string;
  path: string;
}

export type TaskStatus = "working" | "waiting" | "done" | "stopped" | "failed";

export interface Task {
  threadId: string;
  provider: Provider;
  workspace: string;
  ownerId: string;
  /** The agent's own session or thread ID, so follow-ups continue the same conversation. */
  sessionId: string | null;
  status: TaskStatus;
  title: string;
}

interface TaskRow {
  thread_id: string;
  provider: Provider;
  workspace: string;
  owner_id: string;
  session_id: string | null;
  status: TaskStatus;
  title: string;
}

/** Local state: which folders agents may work in, who may use them, and each task's session. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS workspaces (alias TEXT PRIMARY KEY, path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS access (user_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (
        thread_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        workspace TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        title TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alert_hooks (repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL);
    `);
  }

  close() {
    this.db.close();
  }

  setWorkspace(workspace: Workspace) {
    this.db
      .prepare("INSERT INTO workspaces (alias, path) VALUES (?, ?) ON CONFLICT(alias) DO UPDATE SET path = excluded.path")
      .run(workspace.alias, workspace.path);
  }

  removeWorkspace(alias: string): boolean {
    return this.db.prepare("DELETE FROM workspaces WHERE alias = ?").run(alias).changes > 0;
  }

  workspace(alias: string): Workspace | undefined {
    const row = this.db.prepare("SELECT alias, path FROM workspaces WHERE alias = ?").get(alias) as Workspace | undefined;
    return row && { alias: row.alias, path: row.path };
  }

  workspaces(): Workspace[] {
    const rows = this.db.prepare("SELECT alias, path FROM workspaces ORDER BY alias").all() as unknown as Workspace[];
    return rows.map((row) => ({ alias: row.alias, path: row.path }));
  }

  grant(userId: string) {
    this.db.prepare("INSERT OR IGNORE INTO access (user_id) VALUES (?)").run(userId);
  }

  revoke(userId: string): boolean {
    return this.db.prepare("DELETE FROM access WHERE user_id = ?").run(userId).changes > 0;
  }

  hasAccess(userId: string): boolean {
    return this.db.prepare("SELECT 1 FROM access WHERE user_id = ?").get(userId) !== undefined;
  }

  grantees(): string[] {
    return (this.db.prepare("SELECT user_id FROM access ORDER BY user_id").all() as { user_id: string }[]).map(
      (row) => row.user_id,
    );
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

  createTask(task: Omit<Task, "sessionId" | "status">) {
    this.db
      .prepare(
        "INSERT INTO tasks (thread_id, provider, workspace, owner_id, session_id, status, title) VALUES (?, ?, ?, ?, NULL, 'working', ?)",
      )
      .run(task.threadId, task.provider, task.workspace, task.ownerId, task.title);
  }

  task(threadId: string): Task | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE thread_id = ?").get(threadId) as TaskRow | undefined;
    return row && {
      threadId: row.thread_id,
      provider: row.provider,
      workspace: row.workspace,
      ownerId: row.owner_id,
      sessionId: row.session_id,
      status: row.status,
      title: row.title,
    };
  }

  setTaskSession(threadId: string, sessionId: string) {
    this.db.prepare("UPDATE tasks SET session_id = ? WHERE thread_id = ?").run(sessionId, threadId);
  }

  setTaskStatus(threadId: string, status: TaskStatus) {
    this.db.prepare("UPDATE tasks SET status = ? WHERE thread_id = ?").run(status, threadId);
  }

  /** Tasks that were mid-turn when the bot last stopped. */
  interruptedTasks(): string[] {
    return (
      this.db.prepare("SELECT thread_id FROM tasks WHERE status IN ('working', 'waiting')").all() as {
        thread_id: string;
      }[]
    ).map((row) => row.thread_id);
  }

  setAlertHook(repo: string, hookId: number) {
    this.db
      .prepare("INSERT INTO alert_hooks (repo, hook_id) VALUES (?, ?) ON CONFLICT(repo) DO UPDATE SET hook_id = excluded.hook_id")
      .run(repo, hookId);
  }

  alertHook(repo: string): number | undefined {
    const row = this.db.prepare("SELECT hook_id FROM alert_hooks WHERE repo = ?").get(repo) as
      | { hook_id: number }
      | undefined;
    return row?.hook_id;
  }

  removeAlertHook(repo: string) {
    this.db.prepare("DELETE FROM alert_hooks WHERE repo = ?").run(repo);
  }

  alertRepos(): string[] {
    return (this.db.prepare("SELECT repo FROM alert_hooks ORDER BY repo").all() as { repo: string }[]).map(
      (row) => row.repo,
    );
  }
}
