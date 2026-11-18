import type { APIInteractionGuildMember, GuildMember } from "discord.js";
import { capLevel, LEVELS, type Level } from "./agents/types.js";
import type { Store } from "./store.js";

export type Member = GuildMember | APIInteractionGuildMember | null | undefined;

/** Who may use a bot's agents. */
export type Audience = "me" | "everyone" | "picked";

/**
 * Who may use this bot's agents, and what the agents may do for them. They run on the owner's
 * machine, so the owner decides both, for everyone alike. Another agent's bot that brings this
 * one in acts for the person driving that thread, so the same rules apply.
 */
export class Access {
  constructor(
    private readonly ownerId: () => string,
    private readonly store: Store,
    /** A cap set on the machine itself (`agentdock start --max`), which nothing in Discord can raise. */
    private readonly max?: Level,
  ) {}

  isOwner(userId: string): boolean {
    const owner = this.ownerId();
    return owner !== "" && userId === owner;
  }

  get audience(): Audience {
    const saved = this.store.setting("audience");
    if (saved === "me" || saved === "everyone" || saved === "picked") return saved;
    // Bots set up before there was a choice had only the picked roles and people.
    return this.roles.length || this.users.length ? "picked" : "me";
  }

  set audience(audience: Audience) {
    this.store.setSetting("audience", audience);
  }

  /** The level in effect: the owner's choice, held to the machine's cap. */
  get level(): Level {
    return capLevel(this.chosenLevel, this.max);
  }

  /** The owner's choice, before the cap. */
  get chosenLevel(): Level {
    const saved = this.store.setting("level");
    return (LEVELS as readonly string[]).includes(saved ?? "") ? (saved as Level) : "ask";
  }

  set chosenLevel(level: Level) {
    this.store.setSetting("level", level);
  }

  /** The cap set on the machine, if any. */
  get cap(): Level | undefined {
    return this.max && this.max !== "full" ? this.max : undefined;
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
    if (this.isOwner(userId)) return true;
    const audience = this.audience;
    // A member object means they're in the server the message came from.
    if (audience === "everyone") return Boolean(member);
    if (audience === "me") return false;
    if (this.users.includes(userId)) return true;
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
