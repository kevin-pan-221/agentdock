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
    return this.isOwner(userId) || hasRole(member, this.roleId());
  }

  /**
   * An agent runs on its owner's machine, so others may ping it only once its owner shares it:
   * with everyone who can use AgentDock, or with the holders of the agent's own users role.
   */
  canPing(userId: string, member: Member, agent: { ownerId: string; shared: boolean; usersRoleId: string | null }): boolean {
    if (!this.canUse(userId, member)) return false;
    return userId === agent.ownerId || agent.shared || hasRole(member, agent.usersRoleId ?? undefined);
  }
}

function hasRole(member: Member, roleId: string | undefined): boolean {
  if (!roleId || !member) return false;
  // Interactions can carry raw member data, where roles are a plain ID list.
  return Array.isArray(member.roles) ? member.roles.includes(roleId) : member.roles.cache.has(roleId);
}
