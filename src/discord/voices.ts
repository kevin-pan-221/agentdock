import type { AnyThreadChannel } from "discord.js";
import { maskSecrets } from "../secrets.js";
import type { MessageSink } from "./render.js";

/**
 * Where an agent's reply goes: the bot's own messages in the thread. `pingable` says which
 * mentioned people a message may notify: only ones resolved for this reply, never @everyone or
 * an ID the agent typed.
 */
export function threadSink(thread: AnyThreadChannel, pingable: (userId: string) => boolean): MessageSink {
  return {
    send: (raw) => {
      const content = maskSecrets(raw);
      return thread.send({
        content,
        allowedMentions: {
          parse: [],
          users: [...new Set([...content.matchAll(/<@(\d+)>/g)].map((match) => match[1]!))].filter(pingable),
        },
      });
    },
  };
}
