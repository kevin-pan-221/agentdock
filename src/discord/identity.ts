import { Team, type ClientApplication } from "discord.js";

/** The owner from .env, or whoever owns the bot application (the team owner for a team app). */
export function resolveOwner(configured: string | undefined, application: Pick<ClientApplication, "owner">): string {
  if (configured) return configured;
  const owner = application.owner;
  const id = owner instanceof Team ? owner.ownerId : owner?.id;
  if (!id) throw new Error("Couldn't tell who owns this bot. Set OWNER_DISCORD_ID in .env.");
  return id;
}
