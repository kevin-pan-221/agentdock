import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { Access } from "../access.js";
import type { Router } from "../router.js";
import type { Store } from "../store.js";
import type { AgentsPanel } from "./panel.js";

export const COMMANDS = [
  new SlashCommandBuilder().setName("agents").setDescription("This bot's agents: what they're doing, who can use them, and their settings"),
  new SlashCommandBuilder().setName("status").setDescription("What this bot's agents are doing, here or anywhere"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop this bot's agents in this thread"),
  new SlashCommandBuilder().setName("help").setDescription("How to talk to this bot's agents"),
].map((command) => command.toJSON());

export interface CommandContext {
  store: Store;
  router: Router;
  access: Access;
  ownerId(): string;
  /** The bot's own mention. */
  me(): string;
}

export function help(me: string): string {
  return [
    `**Talk to me like a person.** Mention me anywhere with what you want, e.g. \`@me fix the flaky login test\`. I answer in a thread; mention me again there to follow up.`,
    "",
    "**Things you can say** (after mentioning me)",
    "- `stop`: stop what I'm doing",
    "- `status` or `what are you doing?`: progress, while I'm working",
    "- `use codex`, or `codex: fix the test`: pick which agent answers in this thread (Claude Code, Codex or Antigravity)",
    "- `work in shieldy`, `new directory my-app`, `switch directory`: choose where I work in this thread",
    "- Answer my questions and approvals by replying in the thread: `yes`, `no`, `always`, an option's number, or your own words",
    "- Mention several bots in one message and we all work in the same thread; I can mention another bot too, to hand it something",
    "",
    "**Commands**: `/agents` (settings and who can use me), `/status`, `/stop`",
  ]
    .join("\n")
    .replaceAll("@me", me);
}

export async function handleCommand(interaction: ChatInputCommandInteraction, context: CommandContext, panel: AgentsPanel) {
  const userId = interaction.user.id;
  const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  try {
    if (interaction.commandName === "help") return await say(help(context.me()));
    if (interaction.commandName === "agents") return await panel.open(interaction);
    if (!context.access.canUse(userId, interaction.member))
      return await say(`These are <@${context.ownerId()}>'s agents, and you're not on their list. They can add you, or one of your roles, in /agents.`);
    if (interaction.commandName === "stop") {
      const stopped = context.router.stop(interaction.channelId, userId);
      if (!stopped.length) return await say("Nothing you can stop is running here.");
      return await interaction.reply({ content: `Stopping ${stopped.join(", ")}… (<@${userId}>)`, allowedMentions: { parse: [] } });
    }
    if (interaction.commandName === "status") {
      const here = context.router.status(interaction.channelId);
      if (here.length) return await say(here.join("\n"));
      return await say(context.store.agents().map((agent) => context.router.agentStatus(agent)).join("\n\n") || "No agents are set up on this bot.");
    }
  } catch (error) {
    console.error(`/${interaction.commandName} failed`, error);
    if (!interaction.replied && !interaction.deferred) await say("Something went wrong; the details are in the bot's log.").catch(() => {});
  }
}
