import type { AnyThreadChannel } from "discord.js";
import { maskSecrets } from "../secrets.js";
import type { MessageSink } from "./render.js";

/**
 * Where an agent's reply goes: the bot's own messages in the thread. `pingable` says which
 * mentions (`<@id>`, `<@&id>`) a message may carry: only ones resolved for this reply, never
 * @everyone or an ID the agent typed. Allowing an agent's @name role is what lets the bot it
 * stands for see the mention; nobody holds those roles, so nobody is notified.
 */
export function threadSink(thread: AnyThreadChannel, pingable: (mention: string) => boolean): MessageSink {
  return {
    send: (raw) => {
      const content = maskSecrets(raw);
      const ids = (pattern: RegExp, prefix: string) =>
        [...new Set([...content.matchAll(pattern)].map((match) => match[1]!))].filter((id) => pingable(`<${prefix}${id}>`));
      return thread.send({ content, allowedMentions: { parse: [], users: ids(/<@(\d+)>/g, "@"), roles: ids(/<@&(\d+)>/g, "@&") } });
    },
  };
}
