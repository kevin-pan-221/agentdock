import type { APIInteractionGuildMember, GuildMember } from "discord.js";

export type Member = GuildMember | APIInteractionGuildMember | null | undefined;

/**
 * Who may do what. Anyone with the AgentDock User role can run agents, answer their questions,
 * and approve actions in tasks they started. The owner can do everything, including server-wide
 * settings and approvals in anyone's task.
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

  canApprove(userId: string, member: Member, taskOwnerId: string): boolean {
    return this.isOwner(userId) || (userId === taskOwnerId && this.canUse(userId, member));
  }
}
