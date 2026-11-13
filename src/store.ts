import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Provider } from "./agents/types.js";

/** `new` tasks are still choosing a project and agent and haven't run yet. */
export type TaskStatus = "new" | "working" | "waiting" | "done" | "stopped" | "failed";

export interface Task {
  threadId: string;
  provider: Provider;
  /** Name of the project folder; null until one is picked. */
  project: string | null;
  ownerId: string;
  /** The agent's own session or thread ID, so follow-ups continue the same conversation. */
  sessionId: string | null;
  status: TaskStatus;
  title: string;
  /** The setup card's message, which is locked once the task starts. */
  cardId: string | null;
}

interface TaskRow {
  thread_id: string;
  provider: Provider;
  project: string | null;
  owner_id: string;
  session_id: string | null;
  status: TaskStatus;
  title: string;
  card_id: string | null;
}

/** Local state: setup IDs, each task's settings and agent session, and alert hooks. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    // The first version kept workspaces, grants, and tasks without a project or setup card.
    // None of that carries over to project folders and roles, so those tables start fresh.
    const columns = this.db.prepare("SELECT name FROM pragma_table_info('tasks')").all() as { name: string }[];
    if (columns.some((column) => column.name === "workspace"))
      this.db.exec("DROP TABLE tasks; DROP TABLE IF EXISTS workspaces; DROP TABLE IF EXISTS access;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (
        thread_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        project TEXT,
        owner_id TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        card_id TEXT
      );
      CREATE TABLE IF NOT EXISTS alert_hooks (repo TEXT PRIMARY KEY, hook_id INTEGER NOT NULL);
    `);
  }

  close() {
    this.db.close();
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

  createTask(task: Pick<Task, "threadId" | "provider" | "project" | "ownerId" | "title">) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO tasks (thread_id, provider, project, owner_id, session_id, status, title) VALUES (?, ?, ?, ?, NULL, 'new', ?)",
      )
      .run(task.threadId, task.provider, task.project, task.ownerId, task.title);
  }

  setTaskSetup(threadId: string, setup: Pick<Task, "provider" | "project">) {
    this.db.prepare("UPDATE tasks SET provider = ?, project = ? WHERE thread_id = ?").run(setup.provider, setup.project, threadId);
  }

  setTaskCard(threadId: string, cardId: string) {
    this.db.prepare("UPDATE tasks SET card_id = ? WHERE thread_id = ?").run(cardId, threadId);
  }

  setTaskTitle(threadId: string, title: string) {
    this.db.prepare("UPDATE tasks SET title = ? WHERE thread_id = ?").run(title, threadId);
  }

  task(threadId: string): Task | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE thread_id = ?").get(threadId) as TaskRow | undefined;
    return row && {
      threadId: row.thread_id,
      provider: row.provider,
      project: row.project,
      ownerId: row.owner_id,
      sessionId: row.session_id,
      status: row.status,
      title: row.title,
      cardId: row.card_id,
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
