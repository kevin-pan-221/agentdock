import { Team, type ClientApplication, type Collection, type OAuth2Guild } from "discord.js";

/** The owner from .env, or whoever owns the bot application (the team owner for a team app). */
export function resolveOwner(configured: string | undefined, application: Pick<ClientApplication, "owner">): string {
  if (configured) return configured;
  const owner = application.owner;
  const id = owner instanceof Team ? owner.ownerId : owner?.id;
  if (!id) throw new Error("Couldn't tell who owns this bot. Set OWNER_DISCORD_ID in .env.");
  return id;
}

/** The server from .env, or the only server the bot has been invited to. */
export function pickGuild(configured: string | undefined, guilds: Collection<string, Pick<OAuth2Guild, "id" | "name">>): string {
  if (configured) {
    if (!guilds.has(configured)) throw new Error(`The bot isn't in server ${configured}. Invite it, then restart.`);
    return configured;
  }
  const [only, ...others] = guilds.values();
  if (!only) throw new Error("The bot isn't in any server yet. Invite it (see the README), then restart.");
  if (others.length) {
    const list = [only, ...others].map((guild) => `  ${guild.id}  ${guild.name}`).join("\n");
    throw new Error(`The bot is in several servers. Set GUILD_ID in .env to one of:\n${list}`);
  }
  return only.id;
}
