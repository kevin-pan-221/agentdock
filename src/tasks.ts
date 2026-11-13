import { ChannelType, ForumChannel, type AnyThreadChannel, type Message } from "discord.js";
import { clip, PROVIDER_NAMES, type AgentRunner, type Provider } from "./agents/types.js";
import { LiveReply, type MessageSink } from "./discord/render.js";
import type { Prompts } from "./discord/prompts.js";
import { AGENT_TAGS, type StatusTag, type TasksChannel } from "./discord/setup.js";
import type { Store, TaskStatus } from "./store.js";

const NO_MENTIONS = { parse: [] } as { parse: [] };

const STATUS: Record<TaskStatus, StatusTag> = {
  working: "Working",
  waiting: "Needs you",
  done: "Done",
  stopped: "Stopped",
  failed: "Failed",
};

interface ActiveTurn {
  abort: AbortController;
  queue: string[];
}

export class TaskError extends Error {}

/** Runs each task's turns in its Discord thread, one at a time, and keeps its status current. */
export class TaskManager {
  private readonly active = new Map<string, ActiveTurn>();

  constructor(
    private readonly store: Store,
    private readonly runners: Record<Provider, AgentRunner>,
    private readonly prompts: Prompts,
  ) {}

  /** Opens a post (or thread) for a new task and runs its first turn. */
  async start(options: {
    channel: TasksChannel;
    userId: string;
    provider: Provider;
    workspace: string;
    prompt: string;
  }): Promise<AnyThreadChannel> {
    const { channel, userId, provider, workspace, prompt } = options;
    if (!this.store.workspace(workspace)) throw new TaskError(`There is no workspace called \`${workspace}\`.`);
    const title = clip(prompt.split("\n")[0] ?? prompt, 90) || "Untitled task";
    const header = `**${PROVIDER_NAMES[provider]}** in \`${workspace}\` · started by <@${userId}>`;
    let thread: AnyThreadChannel;
    if (channel instanceof ForumChannel) {
      thread = await channel.threads.create({
        name: title,
        message: { content: `${header}\n\n${prompt}`.slice(0, 2000), allowedMentions: NO_MENTIONS },
        appliedTags: tagIds(channel, [AGENT_TAGS[provider === "claude" ? 0 : 1], STATUS.working]),
      });
    } else {
      thread = await channel.threads.create({ name: title, type: ChannelType.PublicThread });
      await thread.send({ content: `${header}\n\n${prompt}`.slice(0, 2000), allowedMentions: NO_MENTIONS });
    }
    await thread.members.add(userId).catch(() => {});
    this.store.createTask({ threadId: thread.id, provider, workspace, ownerId: userId, title });
    void this.run(thread, prompt);
    return thread;
  }

  /** Makes a forum post that mentions the bot into a task, using the default agent and workspace. */
  async adopt(thread: AnyThreadChannel, userId: string, provider: Provider, workspace: string, prompt: string) {
    if (!this.store.workspace(workspace)) throw new TaskError(`There is no workspace called \`${workspace}\`.`);
    this.store.createTask({ threadId: thread.id, provider, workspace, ownerId: userId, title: thread.name });
    await this.setTags(thread, provider, "working");
    void this.run(thread, prompt);
  }

  /** Sends a follow-up to the task's agent, or queues it while a turn is still running. */
  async followUp(thread: AnyThreadChannel, message: Message, text: string) {
    const turn = this.active.get(thread.id);
    if (turn) {
      turn.queue.push(text);
      await message.react("⏳").catch(() => {});
      return;
    }
    void this.run(thread, text);
  }

  stop(threadId: string): boolean {
    const turn = this.active.get(threadId);
    if (!turn) return false;
    turn.queue.length = 0;
    turn.abort.abort();
    return true;
  }

  isRunning(threadId: string): boolean {
    return this.active.has(threadId);
  }

  running(): string[] {
    return [...this.active.keys()];
  }

  async shutdown() {
    for (const turn of this.active.values()) turn.abort.abort();
    await Promise.all(Object.values(this.runners).map((runner) => runner.close?.()));
  }

  private async run(thread: AnyThreadChannel, prompt: string): Promise<void> {
    const task = this.store.task(thread.id);
    if (!task) return;
    const workspace = this.store.workspace(task.workspace);
    if (!workspace) {
      await thread.send(`The workspace \`${task.workspace}\` was removed. Add it again with /workspace add.`);
      return;
    }
    const turn: ActiveTurn = { abort: new AbortController(), queue: [] };
    this.active.set(thread.id, turn);
    const name = PROVIDER_NAMES[task.provider];
    const sink: MessageSink = { send: (content) => thread.send({ content, allowedMentions: NO_MENTIONS }) };
    const reply = new LiveReply(sink);
    const started = Date.now();
    await this.setStatus(thread, task.provider, "working");
    await thread.sendTyping().catch(() => {});

    const waitForPerson = async <T>(prompt: () => Promise<T>): Promise<T> => {
      await reply.flush();
      await this.setStatus(thread, task.provider, "waiting");
      try {
        return await prompt();
      } finally {
        if (!turn.abort.signal.aborted) await this.setStatus(thread, task.provider, "working");
      }
    };

    const result = await this.runners[task.provider].runTurn({
      sessionId: task.sessionId,
      cwd: workspace.path,
      prompt,
      signal: turn.abort.signal,
      handlers: {
        onText: (delta) => reply.append(delta),
        onActivity: (summary) => reply.note(summary),
        approve: (request, signal) => waitForPerson(() => this.prompts.approval(thread, task.ownerId, request, signal)),
        ask: (questions, signal) => waitForPerson(() => this.prompts.questions(thread, task.ownerId, questions, signal)),
      },
    });

    if (result.sessionId) this.store.setTaskSession(thread.id, result.sessionId);
    const took = formatDuration(Date.now() - started);
    if (result.status === "completed") {
      await reply.finish(`${name} · ${took} · mention me here to continue`);
      await this.setStatus(thread, task.provider, "done");
    } else if (result.status === "interrupted") {
      await reply.finish(`Stopped after ${took}. Mention me to continue.`);
      await this.setStatus(thread, task.provider, "stopped");
    } else {
      await reply.flush();
      await thread.send({
        content: `**${name} couldn't finish:** ${clip(result.error ?? "unknown error", 1500)}\n-# Mention me to try again.`,
        allowedMentions: NO_MENTIONS,
      });
      await this.setStatus(thread, task.provider, "failed");
    }
    this.active.delete(thread.id);
    const next = turn.queue.shift();
    if (next !== undefined) {
      const rest = turn.queue;
      await this.run(thread, next);
      for (const queued of rest) await this.followUpLater(thread, queued);
    }
  }

  private async followUpLater(thread: AnyThreadChannel, text: string) {
    const turn = this.active.get(thread.id);
    if (turn) turn.queue.push(text);
    else await this.run(thread, text);
  }

  private async setStatus(thread: AnyThreadChannel, provider: Provider, status: TaskStatus) {
    this.store.setTaskStatus(thread.id, status);
    await this.setTags(thread, provider, status);
  }

  private async setTags(thread: AnyThreadChannel, provider: Provider, status: TaskStatus) {
    const parent = thread.parent;
    if (!(parent instanceof ForumChannel)) return;
    await thread
      .setAppliedTags(tagIds(parent, [AGENT_TAGS[provider === "claude" ? 0 : 1], STATUS[status]]))
      .catch(() => {});
  }
}

function tagIds(forum: ForumChannel, names: string[]): string[] {
  return forum.availableTags.filter((tag) => names.includes(tag.name)).map((tag) => tag.id);
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
