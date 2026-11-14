import { ForumChannel, TextChannel, type AnyThreadChannel, type Webhook } from "discord.js";
import type { Provider } from "../agents/types.js";
import type { Store } from "../store.js";
import type { Editable, MessageSink } from "./render.js";

/** Discord's built-in default avatars, so each kind of agent looks distinct without hosting images. */
const AVATARS: Record<Provider, string> = {
  claude: "https://cdn.discordapp.com/embed/avatars/3.png",
  codex: "https://cdn.discordapp.com/embed/avatars/0.png",
  antigravity: "https://cdn.discordapp.com/embed/avatars/4.png",
};

/**
 * Lets AgentDock speak as each agent: replies go through a webhook with the agent's name and
 * avatar, so "amy's Codex" reads like its own bot. One webhook per channel serves every agent.
 */
export class Voices {
  private readonly webhooks = new Map<string, Promise<Webhook>>();

  constructor(private readonly store: Store) {}

  /**
   * `pingable` says which mentioned people an agent's message may notify: only people AgentDock
   * resolved for it, never @everyone or arbitrary IDs the agent typed.
   */
  async sink(thread: AnyThreadChannel, agent: { name: string; provider: Provider }, pingable: (userId: string) => boolean = () => false): Promise<MessageSink> {
    const allowed = (content: string) => ({
      parse: [] as [],
      users: [...new Set([...content.matchAll(/<@(\d+)>/g)].map((match) => match[1]!))].filter(pingable),
    });
    const parent = thread.parent;
    if (!(parent instanceof ForumChannel || parent instanceof TextChannel)) {
      // No webhook possible here; fall back to AgentDock's own messages, labelled with the agent.
      return {
        send: async (content) => {
          const message = await thread.send({ content: `**${agent.name}:** ${content}`, allowedMentions: allowed(content) });
          return { edit: (next: string) => message.edit({ content: `**${agent.name}:** ${next}`, allowedMentions: { parse: [] } }) };
        },
      };
    }
    const webhook = await this.webhook(parent);
    return {
      send: async (content): Promise<Editable> => {
        const message = await webhook.send({
          content,
          username: agent.name.slice(0, 80),
          avatarURL: AVATARS[agent.provider],
          threadId: thread.id,
          allowedMentions: allowed(content),
        });
        return { edit: (next: string) => webhook.editMessage(message.id, { content: next, threadId: thread.id }) };
      },
    };
  }

  private webhook(channel: ForumChannel | TextChannel): Promise<Webhook> {
    let pending = this.webhooks.get(channel.id);
    if (!pending) {
      pending = this.findOrCreate(channel);
      pending.catch(() => this.webhooks.delete(channel.id));
      this.webhooks.set(channel.id, pending);
    }
    return pending;
  }

  private async findOrCreate(channel: ForumChannel | TextChannel): Promise<Webhook> {
    const key = `agentWebhook:${channel.id}`;
    const saved = this.store.setting(key);
    const existing = saved ? (await channel.fetchWebhooks()).get(saved) : undefined;
    if (existing?.token) return existing;
    const created = await channel.createWebhook({ name: "AgentDock agents", reason: "Replies from connected agents" });
    this.store.setSetting(key, created.id);
    return created;
  }
}
