import type { Channel, Message } from "discord.js";
import { labelledFor, type Requester } from "../router.js";
import { addressesAgent, filesOnly, readableRequest, readTaskNote } from "./mentions.js";

/**
 * Who a chain of agents in this thread works for: the person whose message to an agent started
 * it. People chatting in between without addressing an agent don't change whose access and
 * approvals apply. A #tasks thread opened from a note works for whoever the note says asked,
 * once the message it links to confirms it.
 */
export async function drivingPerson(
  message: Message,
  channels: { fetch(id: string): Promise<Channel | null> },
  /** The goal of a swarm in this thread, once this bot has checked whose it is. */
  goal: Message | undefined,
  mentionName: (message: Message, token: string) => string | undefined,
): Promise<Requester | undefined> {
  if (!message.channel.isThread()) return undefined;
  const member = async (userId: string) => message.guild!.members.fetch(userId).catch(() => null);
  // What they asked, as an agent should read it: the goal every agent in the chain works toward.
  const said = (source: Message) => readableRequest(source.content, new Set(), (token) => mentionName(source, token)) || filesOnly(source);
  // shortcut: looks back 100 messages (one Discord page), so a request further back falls to the latest one; page further if busy threads miss it.
  const recent = await message.channel.messages.fetch({ limit: 100, before: message.id }).catch(() => null);
  const requests = [...(recent?.values() ?? [])].sort((a, b) => b.createdTimestamp - a.createdTimestamp).filter((other) => !other.author.bot && (addressesAgent(other) || other.id === goal?.id));
  // A bot's label names whom its agent works for; it's believed only for someone who asked an agent here.
  const claimed = message.author.bot ? labelledFor(message.content) : undefined;
  const asked = (claimed && requests.find((other) => [other.member?.displayName, other.author.displayName, other.author.username].includes(claimed))) || requests[0] || goal;
  if (asked) return { id: asked.author.id, member: asked.member ?? (await member(asked.author.id)), startedWith: said(asked) };
  const starter = await message.channel.fetchStarterMessage().catch(() => null);
  const note = starter?.author.bot ? readTaskNote(starter.content) : undefined;
  if (note) {
    const source = await channels.fetch(note.channelId).catch(() => null);
    const linked = source && "messages" in source ? await source.messages.fetch(note.messageId).catch(() => null) : null;
    if (linked && linked.author.id === note.userId && !linked.author.bot) return { id: note.userId, member: await member(note.userId), startedWith: said(linked) };
  }
  // A thread started on someone's message: they're the one who asked.
  return starter && !starter.author.bot ? { id: starter.author.id, member: starter.member, startedWith: said(starter) } : undefined;
}
