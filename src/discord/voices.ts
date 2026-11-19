import type { AnyThreadChannel } from "discord.js";
import { maskSecrets } from "../secrets.js";
import type { MessageSink } from "./render.js";

/**
 * Where an agent's reply goes: the bot's own messages in the thread. `pingable` says which
 * mentions (`<@id>`, `<@&id>`) a message may carry: only ones resolved for this reply, never
 * @everyone or an ID the agent typed. Allowing an agent's @name role is what lets the bot it
 * stands for see the mention; nobody holds those roles, so nobody is notified.
 */
export function threadSink(
  thread: AnyThreadChannel,
  pingable: (mention: string) => boolean,
  /** Reads a file the agent asked to post, or says why it can't be posted. */
  read: (path: string) => Promise<{ name: string; data: Buffer } | string> = async () => "files can't be posted here",
): MessageSink {
  return {
    send: async (raw, paths = []) => {
      const files: { attachment: Buffer; name: string }[] = [];
      const refused: string[] = [];
      for (const path of paths) {
        const file =
          files.length < MAX_FILES ? await read(path).catch((error: unknown) => (error instanceof Error ? error.message : String(error))) : `Discord takes ${MAX_FILES} files per message`;
        if (typeof file === "string") refused.push(`-# Couldn't attach \`${path}\`: ${file}.`);
        else files.push({ attachment: file.data, name: file.name });
      }
      const content = maskSecrets([raw, ...refused].filter(Boolean).join("\n"));
      const ids = (pattern: RegExp, prefix: string) =>
        [...new Set([...content.matchAll(pattern)].map((match) => match[1]!))].filter((id) => pingable(`<${prefix}${id}>`));
      return thread.send({ content, files, allowedMentions: { parse: [], users: ids(/<@(\d+)>/g, "@"), roles: ids(/<@&(\d+)>/g, "@&") } });
    },
  };
}

const MAX_FILES = 10;
