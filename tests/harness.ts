import type { Message } from "discord.js";
import { Access } from "../src/access.js";
import type { Provider, TurnResult } from "../src/agents/types.js";
import { Prompts } from "../src/discord/prompts.js";
import type { AgentHost, HostTurn } from "../src/hosts/types.js";
import { Router } from "../src/router.js";
import { Store, type Agent } from "../src/store.js";

export const amysCodex: Agent = { id: "codex", ownerId: "amy", provider: "codex", name: "amy's Codex", model: null };

export type Card = { data: { title?: string; description?: string; footer?: { text: string } } };

/** A router for amy's bot, with a fake agent and one Discord thread it works in. */
export function harness(
  projects: string[],
  options: { online?: boolean; allows?: "read" | "edits" | "full"; aliases?: Record<string, { id: string; name: string }>; recordSent?: boolean; worktrees?: boolean } = {},
) {
  const store = new Store(":memory:");
  store.saveAgent(amysCodex);
  const turns: (HostTurn & { provider: Provider })[] = [];
  /** What the agent says on its next turns; "on it" once these run out. */
  const says: string[] = [];
  const finishers: ((result: TurnResult) => void)[] = [];
  /** Threads whose worktrees were removed. */
  const removed: string[] = [];
  /** Files saved for agents, as "folder/name". */
  const savedIn: string[] = [];
  const host: AgentHost = {
    online: options.online ?? true,
    allows: options.allows ?? "full",
    projects: async () => projects,
    inProject: (project, path) => (path.startsWith(`/work/${project}`) ? path.slice("/work/".length) : undefined),
    models: async () => [{ value: "gpt-6", label: "GPT-6" }],
    cloneProject: async (spec: string) => {
      const name = spec.split("/").at(-1)!;
      projects.push(name);
      return name;
    },
    createProject: async (name: string) => {
      if (projects.includes(name)) throw new Error("already there");
      projects.push(name);
      return name;
    },
    usage: async () => ({ windows: [{ label: "5-hour", usedPercent: 42 }] }),
    saveAttachments: async (project, files) => (savedIn.push(...files.map((file) => `${project}/${file.name}`)), { saved: files.map((file) => `.agentdock/uploads/${file.name}`), problems: [] }),
    ...(options.worktrees
      ? {
          worktree: async (project: string, threadId: string) => ({ project: `${project}@${threadId}`, branch: `agentdock/${threadId}` }),
          removeWorktree: async (_project: string, threadId: string) => (removed.push(threadId), undefined),
        }
      : {}),
    readShared: async (_project, path) => (path === "out/chart.png" ? { name: "chart.png", data: Buffer.from("png") } : "there's no such file"),
    runTurn: (provider, turn) => {
      turns.push({ ...turn, provider });
      turn.handlers.onText(says.shift() ?? "on it");
      return new Promise((resolve) => finishers.push(resolve));
    },
  };
  const replies: string[] = [];
  /** What the agent said, as posted. */
  const voiced: string[] = [];
  /** Everyone an agent message was allowed to notify. */
  const pinged: string[] = [];
  const access = new Access(() => "amy", store);
  access.set("allowedRoles", ["role"]);
  const aliases = options.aliases;
  /** Everything the router logged, in order. */
  const logged: { event: string; fields: Record<string, unknown> }[] = [];
  const router = new Router(store, host, new Prompts(), access, () => "<@999>", aliases && { role: (_guildId, agentId) => aliases[agentId] }, (event, fields = {}) =>
    void logged.push({ event, fields }),
  );

  const history = new Map<string, unknown>([
    ["100", { id: "100", content: "the login page 500s", cleanContent: "the login page 500s", author: { displayName: "Sam" }, createdTimestamp: 1 }],
    ["101", { id: "101", content: "Fixed it, see auth.ts", cleanContent: "Fixed it, see auth.ts", webhookId: "w", author: { username: "sam.park's Claude", displayName: "sam.park's Claude" }, createdTimestamp: 2 }],
  ]);
  const sent: { content: string }[] = [];
  let nextSent = 600;
  /** Names of files posted with any message. */
  const uploaded: string[] = [];
  /** Each edit of the working card, latest last. */
  const cardEdits: Card[] = [];
  const thread = {
    id: "thread1",
    name: "New task",
    parent: null,
    parentId: "tasks",
    isThread: () => true,
    guildId: "g",
    guild: {
      members: {
        fetch: async (id: string) => ({ displayName: id === "amy" ? "Amy" : "Bob", user: { username: id }, roles: ["role"] }),
        // One other person in the server, found only by searching.
        search: async ({ query }: { query: string }) =>
          new Map(query.toLowerCase() === "robin" ? [["555", { id: "555", displayName: "Robin", user: { username: "robin", bot: false } }]] : []),
      },
    },
    lastMessageId: "500",
    // Like Discord: one message by ID, or a page of the latest ones before an ID.
    messages: {
      fetch: async (options?: { message?: string; before?: string; limit?: number }) => {
        if (options?.message) return history.get(options.message);
        const before = [...history.values()].filter((message) => !options?.before || BigInt((message as { id: string }).id) < BigInt(options.before));
        const latest = before.sort((a, b) => Number((b as { id: string }).id) - Number((a as { id: string }).id)).slice(0, options?.limit);
        return new Map(latest.map((message) => [(message as { id: string }).id, message]));
      },
    },
    // Agent replies are plain messages that may ping; notes, pickers and cards never ping this way.
    send: async (message: { content: string; components?: unknown[]; embeds?: unknown[]; files?: { name: string }[]; allowedMentions?: { users?: string[]; roles?: string[] } }) => {
      uploaded.push(...(message.files ?? []).map((file) => file.name));
      const isReply = !message.components && !message.embeds && message.allowedMentions?.users !== undefined && !message.content.includes("couldn't finish");
      if (isReply) {
        voiced.push(message.content);
        pinged.push(...(message.allowedMentions?.users ?? []), ...(message.allowedMentions?.roles ?? []).map((id) => `&${id}`));
      } else sent.push(message);
      const id = String(nextSent++);
      // Optionally, what the bot posts lands in the thread's history, as it would on Discord.
      if (options.recordSent && message.content) {
        history.set(id, { id, content: message.content, cleanContent: message.content, author: { id: "999", bot: true, displayName: "amy's bot" }, createdTimestamp: Number(id) });
        thread.lastMessageId = id;
      }
      return { id, edit: async (update: { embeds?: unknown[] }) => void (update.embeds && cardEdits.push(update.embeds[0] as Card)), delete: async () => {} };
    },
    setName: async (name: string) => void (thread.name = name),
    sendTyping: async () => {},
    members: { add: async () => {} },
  };
  const general = { id: "general", isThread: () => false };
  let nextId = 200;
  const started: string[] = [];
  /** Reactions the bot put on each request, as "text:emoji" ("-" for removed). */
  const reactions: string[] = [];
  const ping = async (userId: string, text: string, roles = ["role"], channel: unknown = thread, mentioned: string[] = [], attachments: { name: string; url: string; size: number }[] = []) => {
    const message = {
      id: String(nextId++),
      attachments: new Map(attachments.map((file) => [file.name, file])),
      mentions: { users: new Map(mentioned.map((id) => [id, { id }])) },
      url: "https://discord.com/channels/g/general/1",
      author: { id: userId },
      member: { roles },
      channel,
      reply: async ({ content }: { content: string }) => void replies.push(content),
      react: async (emoji: string) => void reactions.push(`${text}:${emoji}`),
      client: { user: { id: "999" } },
      reactions: {
        cache: new Map([["⏳", { get me() { return reactions.includes(`${text}:⏳`); }, users: { remove: async () => void reactions.push(`${text}:-⏳`) } }]]),
      },
      startThread: async ({ name }: { name: string }) => (started.push(name), thread),
    } as unknown as Message;
    await router.handle(message, store.agent(amysCodex.id)!, text, { id: userId, member: { roles } as never }, async () => {
      started.push(text.split("\n")[0]!);
      return thread as never;
    });
  };
  /** A plain reply in the thread, without mentioning the bot. */
  const say = async (userId: string, content: string) => {
    const message = {
      id: String(nextId++),
      content,
      author: { id: userId },
      channel: thread,
      reply: async ({ content: text }: { content: string }) => void replies.push(text),
      react: async (emoji: string) => void reactions.push(`${content}:${emoji}`),
    } as unknown as Message;
    return router.answerDirectory(message);
  };
  /** Long enough for everything already started to finish, however many steps it takes. */
  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Where the next request's ID starts, to place it after messages a test puts in the history. */
  const nextRequestId = (id: number) => void (nextId = id);
  return { nextRequestId, savedIn, host, removed, logged, history, uploaded, say, store, router, turns, finishers, replies, voiced, sent, thread, ping, settle, general, says, pinged, access, started, reactions, cardEdits, card: () => (sent as { embeds?: Card[] }[]).find((message) => message.embeds)?.embeds?.[0] };
}
