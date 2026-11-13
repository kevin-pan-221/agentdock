import type { APIInteractionGuildMember, GuildMember } from "discord.js";

export type Member = GuildMember | APIInteractionGuildMember | null | undefined;

/**
 * Who may do what. Anyone with the AgentDock User role can open tasks and connect their own
 * agents. The bot's owner also manages server-wide settings such as alerts.
 */
export class Access {
  constructor(
    private readonly ownerId: () => string,
    private readonly roleId: () => string | undefined,
  ) {}

  isOwner(userId: string): boolean {
    const owner = this.ownerId();
    return owner !== "" && userId === owner;
  }

  canUse(userId: string, member: Member): boolean {
    if (this.isOwner(userId)) return true;
    const roleId = this.roleId();
    if (!roleId || !member) return false;
    // Interactions can carry raw member data, where roles are a plain ID list.
    return Array.isArray(member.roles) ? member.roles.includes(roleId) : member.roles.cache.has(roleId);
  }

  /** An agent runs on its owner's machine, so others may ping it only once its owner shares it. */
  canPing(userId: string, member: Member, agent: { ownerId: string; shared: boolean }): boolean {
    return this.canUse(userId, member) && (userId === agent.ownerId || agent.shared);
  }
}
