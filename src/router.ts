import {
  ActionRowBuilder,
  ChannelType,
  ForumChannel,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  type AnyThreadChannel,
  type Collection,
  type Interaction,
  type Message,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import type { Access } from "./access.js";
import { clip, PROVIDER_NAMES } from "./agents/types.js";
import type { Prompts } from "./discord/prompts.js";
import { LiveReply } from "./discord/render.js";
import type { StatusTag, TasksChannel } from "./discord/setup.js";
import type { Voices } from "./discord/voices.js";
import type { AgentHost } from "./hosts/types.js";
import type { ApprovalRequest, ModelOption, Usage } from "./agents/types.js";
import type { Agent, PermissionLevel, Session, SessionStatus, Store } from "./store.js";

const NO_MENTIONS = { parse: [] } as { parse: [] };
const UNTITLED = "New task";
/** How much of the thread an agent is shown when it's pinged. */
const CONTEXT_MESSAGES = 50;
const CONTEXT_CHARS = 12_000;

const TAGS: Record<SessionStatus, StatusTag> = {
  new: "New",
  working: "Working",
  waiting: "Needs you",
  done: "Done",
  stopped: "Stopped",
  failed: "Failed",
};

interface ActiveTurn {
  abort: AbortController;
  /** Who pinged the agent this turn; they may stop it and answer its questions. */
  userId: string;
  queue: { text: string; userId: string; messageId: string }[];
}

/** A first ping that arrived before its agent knew which directory to use. */
interface WaitingForProject {
  text: string;
  userId: string;
  messageId: string;
}

/**
 * Sends each `@agent` ping in a thread to that agent's machine and streams the reply back under
 * the agent's name. Every agent keeps its own session per thread, so several can work in one.
 */
export class Router {
  private readonly active = new Map<string, ActiveTurn>();
  private readonly waiting = new Map<string, WaitingForProject>();
  private readonly modelCache = new Map<string, { at: number; models: ModelOption[] }>();

  constructor(
    private readonly store: Store,
    private readonly host: (deviceId: string) => AgentHost | undefined,
    private readonly prompts: Prompts,
    private readonly access: Access,
    private readonly voices: Voices,
  ) {}

  /** Opens a task thread and lists the agents the person can ping in it. */
  async open(channel: TasksChannel, userId: string, title: string | null): Promise<AnyThreadChannel> {
    const name = (title && clip(title, 90)) || UNTITLED;
    const intro = { content: this.intro(userId), allowedMentions: NO_MENTIONS };
    const thread =
      channel instanceof ForumChannel
        ? await channel.threads.create({ name, message: intro, appliedTags: tagIds(channel, [TAGS.new]) })
        : await channel.threads.create({ name, type: ChannelType.PublicThread });
    if (!(channel instanceof ForumChannel)) await thread.send(intro);
    this.store.createThread({ threadId: thread.id, ownerId: userId });
    await thread.members.add(userId).catch(() => {});
    return thread;
  }

  /**
   * A message that pings one or more agents. Agents only work in #tasks: a ping anywhere else
   * opens a #tasks post with the request, and the original channel gets a link to it.
   * Returns false when it pings none.
   */
  async handle(message: Message, agents: Agent[], text: string, tasks: TasksChannel): Promise<boolean> {
    if (!agents.length) return false;
    const channel = message.channel;
    if (channel.isThread() && channel.parentId === tasks.id) {
      this.store.createThread({ threadId: channel.id, ownerId: message.author.id });
      for (const agent of agents) await this.ping(channel, agent, message, text);
      return true;
    }
    // Say no here, before opening a post that nothing would run in.
    const ready: Agent[] = [];
    for (const agent of agents) {
      const refusal = this.refusal(agent, message);
      if (refusal) await message.reply({ content: refusal, allowedMentions: NO_MENTIONS }).catch(() => {});
      else ready.push(agent);
    }
    if (!ready.length) return true;
    const thread = await this.openFrom(tasks, message, text);
    await message.reply({ content: `Started in ${thread}.`, allowedMentions: NO_MENTIONS }).catch(() => {});
    for (const agent of ready) await this.ping(thread, agent, message, text);
    return true;
  }

  /** Handles the directory picker and its "new directory" form; false when the interaction isn't one. */
  async handlePicker(interaction: Interaction): Promise<boolean> {
    const fromMenu = interaction.isStringSelectMenu() && interaction.customId.startsWith("pick:");
    const fromForm = interaction.isModalSubmit() && interaction.customId.startsWith("newdir:");
    if (!fromMenu && !fromForm) return false;
    const agent = this.store.agent(interaction.customId.slice(interaction.customId.indexOf(":") + 1));
    const threadId = interaction.channelId ?? "";
    const key = `${threadId}:${agent?.id}`;
    const waiting = this.waiting.get(key);
    const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
    if (!agent) return reply("That agent was removed."), true;
    // After a restart the request that asked is gone, but the pick still counts.
    const picker = waiting?.userId ?? this.store.thread(threadId)?.ownerId;
    if (interaction.user.id !== picker && interaction.user.id !== agent.ownerId)
      return reply(`Only <@${picker ?? agent.ownerId}> or <@${agent.ownerId}> can pick this.`), true;

    let project: string | undefined;
    if (interaction.isStringSelectMenu()) {
      project = interaction.values[0];
      if (project === NEW_DIRECTORY) {
        await interaction.showModal(newDirectoryForm(agent));
        return true;
      }
    } else if (interaction.isModalSubmit()) {
      // Making the folder can mean a round trip to another machine, so answer Discord first.
      await interaction.deferUpdate();
      const name = interaction.fields.getTextInputValue("name").trim();
      try {
        const host = this.host(agent.deviceId);
        if (!host?.online) throw new Error(`**${agent.name}**'s machine is offline.`);
        project = await host.createProject(name);
      } catch (error) {
        await interaction.followUp({ content: `Couldn't create \`${name}\`: ${error instanceof Error ? error.message : String(error)}`, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
        return true;
      }
    }
    if (!project) return true;
    this.waiting.delete(key);
    const session = this.session(threadId, agent);
    // An agent's session lives in its old folder, so a move starts a fresh one; the thread so far
    // goes along as context instead.
    const moved = session.project !== null && session.project !== project;
    this.store.saveSession({ ...session, project, ...(moved ? { sessionId: null, seenMessageId: null } : {}) });
    if (moved && interaction.channel?.isThread())
      await interaction.channel
        .send({ content: `-# **${agent.name}** moved from \`${session.project}\` to \`${project}\` (<@${interaction.user.id}>).`, allowedMentions: NO_MENTIONS })
        .catch(() => {});
    const next = waiting ? "" : ` Ping <@&${agent.roleId}> with your request to start.`;
    const made = fromForm ? "a new directory, " : "";
    const done = { content: `**${agent.name}** will work in ${made}\`${project}\`.${next}`, components: [], allowedMentions: NO_MENTIONS };
    if (interaction.isStringSelectMenu()) await interaction.update(done);
    else if (interaction.isModalSubmit()) await interaction.editReply(done);
    const thread = interaction.channel;
    if (waiting && thread?.isThread()) void this.run(thread, agent, waiting);
    return true;
  }

  /** Stops the agents working in a thread that this person may stop; returns their names. */
  stop(threadId: string, userId: string): string[] {
    const stopped: string[] = [];
    for (const session of this.store.sessions(threadId)) {
      const turn = this.active.get(`${threadId}:${session.agentId}`);
      const agent = this.store.agent(session.agentId);
      if (!turn || !agent) continue;
      if (userId !== turn.userId && userId !== agent.ownerId && !this.access.isOwner(userId)) continue;
      turn.queue.length = 0;
      turn.abort.abort();
      stopped.push(agent.name);
    }
    return stopped;
  }

  /** One line per agent that has worked in the thread. */
  status(threadId: string): string[] {
    return this.store.sessions(threadId).flatMap((session) => {
      const agent = this.store.agent(session.agentId);
      if (!agent) return [];
      const running = this.active.has(`${threadId}:${agent.id}`);
      const status = (session.status === "working" || session.status === "waiting") && !running ? "stopped" : session.status;
      const offline = this.host(agent.deviceId)?.online ? "" : " · its machine is offline";
      return [`**${agent.name}**${session.project ? ` in \`${session.project}\`` : ""} · ${status}${offline}`];
    });
  }

  /** The models an agent's machine offers, cached briefly since listing them starts the CLI. */
  async models(agent: Agent): Promise<ModelOption[]> {
    const cached = this.modelCache.get(agent.id);
    if (cached && cached.at > Date.now() - 10 * 60_000) return cached.models;
    const host = this.host(agent.deviceId);
    if (!host?.online) throw new Error(`**${agent.name}**'s machine is offline.`);
    const models = await host.models(agent.provider);
    this.modelCache.set(agent.id, { at: Date.now(), models });
    return models;
  }

  async usage(agent: Agent): Promise<Usage | undefined> {
    const host = this.host(agent.deviceId);
    if (!host?.online) throw new Error("its machine is offline");
    return host.usage(agent.provider);
  }

  /** One agent at a glance: where it runs, its settings, and what it's doing. */
  agentStatus(agent: Agent, machine: string): string {
    const online = this.host(agent.deviceId)?.online ?? false;
    const level = { ask: "asks before commands and edits", edits: "edits without asking", full: "never asks" }[agent.permission];
    const sharing = agent.shared ? "shared with everyone" : agent.usersRoleId ? `shared with <@&${agent.usersRoleId}>` : "owner only";
    const sessions = this.store.sessionsForAgent(agent.id);
    const busy = sessions.filter((session) => this.active.has(`${session.threadId}:${agent.id}`));
    const now = busy.map((session) => {
      const state = session.status === "waiting" ? "needs you" : "working";
      return `- <#${session.threadId}> · ${state}${session.project ? ` in \`${session.project}\`` : ""}`;
    });
    const recent = sessions
      .filter((session) => !busy.includes(session))
      .slice(0, 5)
      .map((session) => `- <#${session.threadId}>${session.project ? ` · \`${session.project}\`` : ""} · ${session.status === "working" || session.status === "waiting" ? "stopped" : session.status}`);
    return [
      `**${agent.name}** · ${PROVIDER_NAMES[agent.provider]} · <@${agent.ownerId}>'s`,
      `${online ? "🟢 Online" : "⚫ Offline"} on ${machine}`,
      `Model: ${agent.model ? `\`${agent.model}\`` : "its default"} · ${level} · ${sharing}`,
      busy.length ? `**Working now**\n${now.join("\n")}` : "Not working on anything right now.",
      ...(recent.length ? [`**Recent threads**\n${recent.join("\n")}`] : []),
    ].join("\n");
  }

  running(): string[] {
    return [...new Set([...this.active.keys()].map((key) => key.split(":")[0]!))];
  }

  shutdown() {
    for (const turn of this.active.values()) turn.abort.abort();
  }

  /** Why this person can't use this agent right now, if they can't. */
  private refusal(agent: Agent, message: Message): string | undefined {
    if (!this.access.canPing(message.author.id, message.member, agent))
      return `**${agent.name}** runs on <@${agent.ownerId}>'s machine and isn't shared. They can share it with \`/agents share\`.`;
    if (!this.host(agent.deviceId)?.online)
      return `**${agent.name}** is offline: its machine isn't connected right now. <@${agent.ownerId}> can start it with \`agentdock start\`.`;
    return undefined;
  }

  /** Opens a #tasks post for a request made somewhere else, quoting it. */
  private async openFrom(tasks: TasksChannel, message: Message, text: string): Promise<AnyThreadChannel> {
    const name = clip(text.split("\n")[0] || UNTITLED, 90);
    const content = `<@${message.author.id}> asked in ${message.url}:\n${text}`.slice(0, 2000);
    const thread =
      tasks instanceof ForumChannel
        ? await tasks.threads.create({ name, message: { content, allowedMentions: NO_MENTIONS }, appliedTags: tagIds(tasks, [TAGS.new]) })
        : await tasks.threads.create({ name, type: ChannelType.PublicThread });
    if (!(tasks instanceof ForumChannel)) await thread.send({ content, allowedMentions: NO_MENTIONS });
    this.store.createThread({ threadId: thread.id, ownerId: message.author.id });
    await thread.members.add(message.author.id).catch(() => {});
    return thread;
  }

  private async ping(thread: AnyThreadChannel, agent: Agent, message: Message, text: string) {
    const reply = (content: string) => message.reply({ content, allowedMentions: NO_MENTIONS }).catch(() => {});
    const refusal = this.refusal(agent, message);
    if (refusal) return reply(refusal);
    const host = this.host(agent.deviceId)!;
    const key = `${thread.id}:${agent.id}`;
    const ping = { text, userId: message.author.id, messageId: message.id };
    const turn = this.active.get(key);
    if (turn) {
      turn.queue.push(ping);
      await message.react("⏳").catch(() => {});
      return;
    }

    const session = this.session(thread.id, agent);
    const projects = await host.projects();
    if (session.project && projects.includes(session.project)) return void this.run(thread, agent, ping);
    if (session.project) await reply(`The directory \`${session.project}\` is gone from ${agent.name}'s machine; pick another.`);
    if (projects.length === 1) {
      this.store.saveSession({ ...session, project: projects[0]! });
      return void this.run(thread, agent, ping);
    }
    this.waiting.set(key, ping);
    await thread.send({ ...pickerMessage(agent, projects, null), allowedMentions: NO_MENTIONS });
  }

  /** For /directory: a dropdown that moves an agent to another directory in this thread, or why it can't. */
  async projectPicker(threadId: string, agent: Agent, userId: string): Promise<{ content: string; components?: ActionRowBuilder<MessageActionRowComponentBuilder>[] }> {
    const thread = this.store.thread(threadId);
    if (!thread) return { content: "Run this inside a #tasks post." };
    if (userId !== thread.ownerId && userId !== agent.ownerId && !this.access.isOwner(userId))
      return { content: `Only <@${thread.ownerId}>, who opened this post, or <@${agent.ownerId}> can change **${agent.name}**'s directory here.` };
    if (this.active.has(`${threadId}:${agent.id}`)) return { content: `**${agent.name}** is working; \`/stop\` it first.` };
    const host = this.host(agent.deviceId);
    if (!host?.online) return { content: `**${agent.name}**'s machine is offline, so its directories can't be listed.` };
    const projects = await host.projects();
    return pickerMessage(agent, projects, this.store.session(threadId, agent.id)?.project ?? null);
  }

  private session(threadId: string, agent: Agent): Session {
    return (
      this.store.session(threadId, agent.id) ?? {
        threadId,
        agentId: agent.id,
        project: null,
        sessionId: null,
        status: "new",
        seenMessageId: null,
      }
    );
  }

  private async run(thread: AnyThreadChannel, agent: Agent, ping: WaitingForProject): Promise<void> {
    const key = `${thread.id}:${agent.id}`;
    const host = this.host(agent.deviceId);
    const session = this.session(thread.id, agent);
    if (!host || !session.project) return;
    const turn: ActiveTurn = { abort: new AbortController(), userId: ping.userId, queue: [] };
    this.active.set(key, turn);
    const prompt = await this.withContext(thread, agent, session, ping);
    const save = (status: SessionStatus, sessionId = session.sessionId) => {
      this.store.saveSession({ ...session, sessionId, status, seenMessageId: ping.messageId });
      return this.setTag(thread, status);
    };
    if (thread.name === UNTITLED) await thread.setName(clip(ping.text.split("\n")[0] || UNTITLED, 90)).catch(() => {});
    await save("working");
    const reply = new LiveReply(await this.voices.sink(thread, agent));
    const started = Date.now();
    let steps = 0;
    reply.status("Working…");
    const audience = (userIds: string[]) => ({ agentName: agent.name, userIds: [...new Set(userIds)] });
    const waitForPerson = async <T>(ask: () => Promise<T>): Promise<T> => {
      await reply.flush();
      await save("waiting");
      try {
        return await ask();
      } finally {
        if (!turn.abort.signal.aborted) await save("working");
      }
    };

    // Read fresh, so a model change applies from the next turn on.
    const model = this.store.agent(agent.id)?.model ?? null;
    const result = await host.runTurn(agent.provider, {
      project: session.project,
      model,
      sessionId: session.sessionId,
      prompt,
      signal: turn.abort.signal,
      handlers: {
        onText: (delta) => reply.append(delta),
        // Tool calls update one status line rather than piling up in the chat.
        onActivity: (summary) => reply.status(`Working… ${clip(summary, 80)} · ${++steps} step${steps === 1 ? "" : "s"}`),
        approve: (request, signal) => {
          // Read the level fresh, so changing it takes effect mid-turn.
          const level = this.store.agent(agent.id)?.permission ?? "ask";
          if (ping.userId === agent.ownerId && autoApproves(level, request)) return Promise.resolve("allow");
          return waitForPerson(() => this.prompts.approval(thread, audience([agent.ownerId]), request, signal));
        },
        ask: (questions, signal) =>
          waitForPerson(() => this.prompts.questions(thread, audience([ping.userId, agent.ownerId]), questions, signal)),
      },
    });

    const took = formatDuration(Date.now() - started);
    const where = `in ${session.project}${model ? ` · ${model}` : ""}`;
    if (result.status === "completed") await reply.finish(`${where} · ${took} · ping @${agent.name} to continue`);
    else if (result.status === "interrupted") await reply.finish(`${where} · stopped after ${took}`);
    else {
      await reply.flush();
      await thread.send({
        content: `**${agent.name} couldn't finish:** ${clip(result.error ?? "unknown error", 1500)}`,
        allowedMentions: NO_MENTIONS,
      });
    }
    this.active.delete(key);
    const status = result.status === "completed" ? "done" : result.status === "interrupted" ? "stopped" : "failed";
    await save(status, result.sessionId ?? session.sessionId);
    // Pings that came in while the agent worked go to it together, in order.
    const last = turn.queue.at(-1);
    if (last) void this.run(thread, agent, { ...last, text: turn.queue.map((queued) => queued.text).join("\n\n") });
  }

  /**
   * Adds what was said in the thread since this agent last looked, so an agent pinged after
   * another can see that agent's replies and the people's messages in between.
   */
  private async withContext(thread: AnyThreadChannel, agent: Agent, session: Session, ping: WaitingForProject): Promise<string> {
    // Discord fetches either before or after an ID, not between two, so take the latest and trim.
    const fetched: Collection<string, Message> | null = await thread.messages
      .fetch({ limit: CONTEXT_MESSAGES, before: ping.messageId })
      .catch(() => null);
    const seen = session.seenMessageId ? BigInt(session.seenMessageId) : 0n;
    const lines = [...(fetched?.values() ?? [])]
      .filter((message) => BigInt(message.id) > seen)
      .filter((message) => message.content.trim() && !(message.webhookId && message.author.username === agent.name))
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((message) => `${message.member?.displayName ?? message.author.displayName}: ${message.cleanContent}`);
    const author = (await thread.guild.members.fetch(ping.userId).catch(() => null))?.displayName ?? "Someone";
    const request = `${author} (on Discord): ${ping.text}`;
    if (!lines.length) return request;
    let context = lines.join("\n");
    if (context.length > CONTEXT_CHARS) context = `…${context.slice(-CONTEXT_CHARS)}`;
    return `Recent messages in this Discord thread, oldest first:\n${context}\n\n${request}`;
  }

  private intro(userId: string): string {
    const agents = this.store.agents().filter((agent) => agent.ownerId === userId || agent.shared);
    const list = agents.length ? agents.map((agent) => `<@&${agent.roleId}>`).join(", ") : "none yet: connect yours with `/agents connect`";
    return `Task opened by <@${userId}>. Ping an agent with what you'd like done.\n-# Yours and agents shared with everyone: ${list}`;
  }

  private async setTag(thread: AnyThreadChannel, status: SessionStatus) {
    const parent = thread.parent;
    if (!(parent instanceof ForumChannel)) return;
    // With several agents in a thread, the tag shows whatever happened most recently.
    await thread.setAppliedTags(tagIds(parent, [TAGS[status]])).catch(() => {});
  }
}

/**
 * Whether an owner's own agent may go ahead without asking. Only ever for the owner's pings:
 * someone the agent is shared with still needs the owner to approve what runs on their machine.
 */
export function autoApproves(level: PermissionLevel, request: Pick<ApprovalRequest, "kind">): boolean {
  return level === "full" || (level === "edits" && request.kind === "edit");
}

/** Not a valid folder name for AgentDock, so it can't clash with a real directory. */
const NEW_DIRECTORY = "agentdock:new-directory";

function newDirectoryForm(agent: Agent) {
  return new ModalBuilder()
    .setCustomId(`newdir:${agent.id}`)
    .setTitle(clip(`New directory for ${agent.name}`, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("name")
          .setLabel("Name")
          .setPlaceholder("my-new-app")
          .setStyle(TextInputStyle.Short)
          .setMinLength(1)
          .setMaxLength(100)
          .setRequired(true),
      ),
    );
}

function pickerMessage(agent: Agent, projects: string[], current: string | null) {
  // One of Discord's 25 menu slots goes to "New directory".
  const listed = projects.slice(0, 24);
  // Keep the current pick visible even when it isn't among the first 24.
  if (current && projects.includes(current) && !listed.includes(current)) listed.splice(23, 1, current);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`pick:${agent.id}`)
    .setPlaceholder("Pick a directory")
    .addOptions(
      ...listed.map((project) => ({ label: clip(project, 100), value: project, default: project === current })),
      { label: "➕ New directory…", value: NEW_DIRECTORY, description: "Create an empty one for this task" },
    );
  return {
    content: `Which directory should **${agent.name}** work in?${current ? ` Now: \`${current}\`.` : ""}`,
    components: [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu)],
  };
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
