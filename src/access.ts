import type { APIInteractionGuildMember, GuildMember } from "discord.js";
import type { Store } from "./store.js";

export type Member = GuildMember | APIInteractionGuildMember | null | undefined;

/**
 * Who may use this bot's agents. They run on the owner's machine, so the owner decides: the
 * roles and people picked in /agents. Another agent's bot that brings this one in acts for the
 * person driving that thread, so the same list applies. Nobody else gets an answer.
 */
export class Access {
  constructor(
    private readonly ownerId: () => string,
    private readonly store: Store,
  ) {}

  isOwner(userId: string): boolean {
    const owner = this.ownerId();
    return owner !== "" && userId === owner;
  }

  get roles(): string[] {
    return this.list("allowedRoles");
  }

  get users(): string[] {
    return this.list("allowedUsers");
  }

  set(kind: "allowedRoles" | "allowedUsers", ids: string[]) {
    this.store.setSetting(kind, JSON.stringify([...new Set(ids)]));
  }

  canUse(userId: string, member: Member): boolean {
    if (this.isOwner(userId) || this.users.includes(userId)) return true;
    if (!member) return false;
    const allowed = this.roles;
    // Interactions can carry raw member data, where roles are a plain ID list.
    const roles = member.roles;
    return Array.isArray(roles) ? roles.some((id) => allowed.includes(id)) : allowed.some((id) => roles.cache.has(id));
  }

  private list(key: string): string[] {
    try {
      const value: unknown = JSON.parse(this.store.setting(key) ?? "[]");
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }
}
