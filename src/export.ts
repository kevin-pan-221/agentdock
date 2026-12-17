import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REST, Routes, type APIChannel, type APIMessage } from "discord.js";
import { maskSecrets, registerSecret } from "./secrets.js";

/** A thread or message link (the thread is the channel in either), or a bare ID. */
export function threadIdFrom(input: string): string | undefined {
  const link = /discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d+)/.exec(input);
  if (link) return link[1];
  return /^\d{17,20}$/.test(input.trim()) ? input.trim() : undefined;
}

/** This bot's log lines for one thread, oldest first, from every day's file. */
export function threadLog(logDir: string, threadId: string): string[] {
  if (!existsSync(logDir)) return [];
  return readdirSync(logDir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) => readFileSync(join(logDir, name), "utf8").split("\n"))
    .filter((line) => {
      try {
        return (JSON.parse(line) as { thread?: unknown }).thread === threadId;
      } catch {
        return false;
      }
    });
}

/** The thread as text: each message with its author, cards (embeds) and attachments. */
export function transcript(messages: APIMessage[]): string {
  return messages
    .map((message) => {
      const who = `${message.author.global_name ?? message.author.username}${message.author.bot ? " [bot]" : ""}`;
      const lines = [`[${message.timestamp.slice(0, 19).replace("T", " ")}Z] ${who}:${message.content ? ` ${message.content}` : ""}`];
      for (const embed of message.embeds) {
        const parts = [embed.title, embed.description, ...(embed.fields ?? []).map((field) => `${field.name}: ${field.value}`), embed.footer?.text].filter(Boolean);
        lines.push(`  [card] ${parts.join(" | ")}`);
      }
      for (const file of message.attachments) lines.push(`  [file] ${file.filename}`);
      return lines.join("\n");
    })
    .join("\n");
}

// shortcut: stops at 5000 messages; raise it if a thread ever outgrows that.
const MOST = 5000;

/** Writes one thread's messages and this bot's log lines for it to a file here; returns its path. */
export async function exportThread(token: string, home: string, input: string): Promise<string> {
  const threadId = threadIdFrom(input);
  if (!threadId) throw new Error(`"${input}" isn't a thread link or ID. In Discord, right-click the thread and pick Copy Link.`);
  registerSecret(token);
  const rest = new REST().setToken(token);
  const channel = (await rest.get(Routes.channel(threadId)).catch(() => {
    throw new Error("Your bot can't see that thread. Is the bot in that server, and can it read the channel?");
  })) as APIChannel;
  const messages: APIMessage[] = [];
  while (messages.length < MOST) {
    const query = new URLSearchParams({ limit: "100", ...(messages.length ? { before: messages[messages.length - 1]!.id } : {}) });
    const page = (await rest.get(Routes.channelMessages(threadId), { query })) as APIMessage[];
    messages.push(...page);
    if (page.length < 100) break;
  }
  messages.reverse();
  const log = threadLog(join(home, "logs"), threadId);
  const text = [
    `# ${"name" in channel && channel.name ? channel.name : "Thread"} (${threadId})`,
    "",
    `## Messages (${messages.length})`,
    "",
    transcript(messages),
    "",
    `## This bot's log for the thread (${log.length} events)`,
    "",
    "```jsonl",
    ...log,
    "```",
    "",
  ].join("\n");
  const file = resolve(`agentdock-thread-${threadId}.md`);
  writeFileSync(file, maskSecrets(text));
  return file;
}
