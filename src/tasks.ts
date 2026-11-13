import {
  ActionRowBuilder,
  ChannelType,
  ForumChannel,
  MessageFlags,
  StringSelectMenuBuilder,
  type AnyThreadChannel,
  type Interaction,
  type Message,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { Access } from "./access.js";
import { clip, PROVIDER_NAMES, type AgentRunner, type Provider } from "./agents/types.js";
import { LiveReply, type MessageSink } from "./discord/render.js";
import type { Prompts } from "./discord/prompts.js";
import { AGENT_TAGS, type StatusTag, type TasksChannel } from "./discord/setup.js";
import type { Projects } from "./projects.js";
import type { Store, Task, TaskStatus } from "./store.js";

const NO_MENTIONS = { parse: [] } as { parse: [] };
const UNTITLED = "New task";
const PROVIDERS = Object.keys(PROVIDER_NAMES) as Provider[];

const STATUS: Record<TaskStatus, StatusTag> = {
  new: "New",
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

/**
 * Each task is a thread in #tasks. It opens with a setup card for picking the project and agent;
 * the first mention starts the agent, and later mentions continue the same session.
 */
export class TaskManager {
  private readonly active = new Map<string, ActiveTurn>();
  /** First prompts that arrived before a project was picked, sent once one is. */
  private readonly waitingForProject = new Map<string, string>();
  private readonly attaching = new Map<string, Promise<void>>();

  constructor(
    private readonly store: Store,
    private readonly runners: Record<Provider, AgentRunner>,
    private readonly prompts: Prompts,
    private readonly projects: Projects,
    private readonly access: Access,
    private readonly defaultAgent: Provider,
  ) {}

  /** Opens a new task thread with its setup card. */
  async create(channel: TasksChannel, userId: string, title: string | null): Promise<AnyThreadChannel> {
    const name = (title && clip(title, 90)) || UNTITLED;
    const draft = this.draft(userId, name);
    let thread: AnyThreadChannel;
    if (channel instanceof ForumChannel) {
      thread = await channel.threads.create({
        name,
        message: { ...this.card(draft), allowedMentions: NO_MENTIONS },
        appliedTags: tagIds(channel, [agentTag(draft.provider), STATUS.new]),
      });
    } else {
      thread = await channel.threads.create({ name, type: ChannelType.PublicThread });
    }
    this.store.createTask({ ...draft, threadId: thread.id });
    // A forum post's first message shares the post's ID; a plain thread gets the card as a reply.
    const cardId = channel instanceof ForumChannel ? thread.id : (await thread.send({ ...this.card(draft), allowedMentions: NO_MENTIONS })).id;
    this.store.setTaskCard(thread.id, cardId);
    await thread.members.add(userId).catch(() => {});
    return thread;
  }

  /** Turns a post someone made in the #tasks forum into a task. Safe to call more than once. */
  attach(thread: AnyThreadChannel): Promise<void> {
    if (this.store.task(thread.id)) return Promise.resolve();
    const pending =
      this.attaching.get(thread.id) ??
      (async () => {
        const draft = this.draft(thread.ownerId ?? "", thread.name);
        this.store.createTask({ ...draft, threadId: thread.id });
        const card = await thread.send({ ...this.card(draft), allowedMentions: NO_MENTIONS });
        this.store.setTaskCard(thread.id, card.id);
        await this.setTags(thread, draft.provider, "new");
      })().finally(() => this.attaching.delete(thread.id));
    this.attaching.set(thread.id, pending);
    return pending;
  }

  /** A mention in a task thread: the first one starts the agent, later ones continue it. */
  async prompt(thread: AnyThreadChannel, message: Message, text: string) {
    await this.attaching.get(thread.id);
    const task = this.store.task(thread.id);
    if (!task) return;
    if (task.status !== "new") return this.followUp(thread, message, text);
    if (!task.project || !this.projects.get(task.project)) {
      this.waitingForProject.set(thread.id, text);
      await message.reply({ content: "Pick a project in the card above and I'll start.", allowedMentions: NO_MENTIONS });
      return;
    }
    await this.begin(thread, task, text);
  }

  /** Handles the setup card's menus; false when the interaction isn't one. */
  async handleCard(interaction: Interaction): Promise<boolean> {
    if (!interaction.isStringSelectMenu() || !interaction.customId.startsWith("task:")) return false;
    // The card always sits in its task's thread, so the thread identifies the task.
    const field = interaction.customId.slice("task:".length);
    const task = this.store.task(interaction.channelId);
    const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
    if (!task || task.status !== "new") return reply("This task has already started."), true;
    const { id: userId } = interaction.user;
    if (!(this.access.isOwner(userId) || (userId === task.ownerId && this.access.canUse(userId, interaction.member))))
      return reply(`Only <@${task.ownerId}>, who opened this task, can set it up.`), true;

    const value = interaction.values[0];
    const setup = { provider: task.provider, project: task.project };
    if (field === "agent" && PROVIDERS.includes(value as Provider)) setup.provider = value as Provider;
    else if (field === "project" && value && this.projects.get(value)) setup.project = value;
    this.store.setTaskSetup(task.threadId, setup);
    const updated = { ...task, ...setup };
    await interaction.update(this.card(updated));

    const thread = interaction.channel;
    if (thread?.isThread()) {
      await this.setTags(thread, updated.provider, "new");
      const waiting = this.waitingForProject.get(thread.id);
      if (waiting && updated.project) {
        this.waitingForProject.delete(thread.id);
        await this.begin(thread, updated, waiting);
      }
    }
    return true;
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

  /** Locks the card, names an untitled thread after the prompt, and runs the first turn. */
  private async begin(thread: AnyThreadChannel, task: Task, prompt: string) {
    this.store.setTaskStatus(thread.id, "working");
    if (task.cardId) {
      const card = await thread.messages.fetch(task.cardId).catch(() => null);
      await card?.edit({ content: lockedCard(task), components: [], allowedMentions: NO_MENTIONS }).catch(() => {});
    }
    if (thread.name === UNTITLED) {
      const title = clip(prompt.split("\n")[0] ?? prompt, 90);
      this.store.setTaskTitle(thread.id, title);
      await thread.setName(title).catch(() => {});
    }
    void this.run(thread, prompt);
  }

  private async followUp(thread: AnyThreadChannel, message: Message, text: string) {
    const turn = this.active.get(thread.id);
    if (turn) {
      turn.queue.push(text);
      await message.react("⏳").catch(() => {});
      return;
    }
    void this.run(thread, text);
  }

  private async run(thread: AnyThreadChannel, prompt: string): Promise<void> {
    const task = this.store.task(thread.id);
    if (!task) return;
    const project = task.project ? this.projects.get(task.project) : undefined;
    if (!project) {
      await thread.send({ content: `The project folder \`${task.project}\` is gone, so I can't continue this task.`, allowedMentions: NO_MENTIONS });
      await this.setStatus(thread, task.provider, "failed");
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

    const waitForPerson = async <T>(ask: () => Promise<T>): Promise<T> => {
      await reply.flush();
      await this.setStatus(thread, task.provider, "waiting");
      try {
        return await ask();
      } finally {
        if (!turn.abort.signal.aborted) await this.setStatus(thread, task.provider, "working");
      }
    };

    const result = await this.runners[task.provider].runTurn({
      sessionId: task.sessionId,
      cwd: project.path,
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
    // Messages sent while the agent was busy go to it together, in order.
    if (turn.queue.length) void this.run(thread, turn.queue.join("\n\n"));
  }

  private draft(ownerId: string, title: string) {
    const projects = this.projects.list();
    return {
      ownerId,
      title,
      provider: this.defaultAgent,
      project: projects.length === 1 ? projects[0]!.name : null,
    };
  }

  private card(task: Pick<Task, "ownerId" | "provider" | "project">) {
    const projects = this.projects.list().slice(0, 25);
    // Keep the current pick visible even if it fell out of the 25 most recent.
    const picked = task.project ? this.projects.get(task.project) : undefined;
    if (picked && !projects.some((project) => project.name === picked.name)) projects.splice(24, 1, picked);
    const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
    if (projects.length)
      rows.push(
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId("task:project")
            .setPlaceholder("Pick a project")
            .addOptions(
              projects.map((project) => ({
                label: clip(project.name, 100),
                value: project.name,
                description: clip(project.path, 100),
                default: project.name === task.project,
              })),
            ),
        ),
      );
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("task:agent")
          .addOptions(PROVIDERS.map((provider) => ({ label: PROVIDER_NAMES[provider], value: provider, default: provider === task.provider }))),
      ),
    );
    const lead = task.ownerId ? `Task opened by <@${task.ownerId}>.` : "New task.";
    const content = projects.length
      ? `${lead} Pick a project and agent, then **mention me** with what you'd like done.`
      : `${lead} There are no project folders to work in yet. Add one to the bot's projects folder, then pick it here.`;
    return { content, components: rows };
  }

  private async setStatus(thread: AnyThreadChannel, provider: Provider, status: TaskStatus) {
    this.store.setTaskStatus(thread.id, status);
    await this.setTags(thread, provider, status);
  }

  private async setTags(thread: AnyThreadChannel, provider: Provider, status: TaskStatus) {
    const parent = thread.parent;
    if (!(parent instanceof ForumChannel)) return;
    await thread.setAppliedTags(tagIds(parent, [agentTag(provider), STATUS[status]])).catch(() => {});
  }
}

function lockedCard(task: Pick<Task, "ownerId" | "provider" | "project">): string {
  return `**${PROVIDER_NAMES[task.provider]}** in \`${task.project}\` · opened by <@${task.ownerId}>\n-# Mention me to talk to the agent. /stop stops it.`;
}

function agentTag(provider: Provider) {
  return AGENT_TAGS[provider === "claude" ? 0 : 1];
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
