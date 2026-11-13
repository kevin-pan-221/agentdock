import type { Guild } from "discord.js";
import { PROVIDER_NAMES, type Provider } from "./agents/types.js";
import type { NewMachine } from "./hosts/remote.js";
import { LOCAL_DEVICE, type Agent, type Store } from "./store.js";

/**
 * Connected agents and the mentionable roles that stand in for them. Pinging `@amy's Codex` is
 * a role mention; the role has no members, so nobody gets a notification from it.
 */
export class Registry {
  constructor(
    private readonly store: Store,
    private readonly guild: () => Guild | undefined,
  ) {}

  /** Adds (or refreshes) a machine's agents, named after their owner. */
  async register(machine: NewMachine): Promise<{ provider: Provider; name: string }[]> {
    const guild = this.guild();
    if (!guild) throw new Error("AgentDock isn't connected to the server yet.");
    const member = await guild.members.fetch(machine.ownerId).catch(() => null);
    const ownerName = member?.displayName ?? "someone";
    const added: { provider: Provider; name: string }[] = [];
    for (const provider of machine.providers) {
      const id = `${machine.deviceId}:${provider}`;
      const existing = this.store.agent(id);
      const name = existing?.name ?? this.uniqueName(`${ownerName}'s ${PROVIDER_NAMES[provider]}`, machine.label);
      const agent: Agent = {
        id,
        deviceId: machine.deviceId,
        ownerId: machine.ownerId,
        provider,
        name,
        roleId: existing?.roleId ?? "",
        shared: existing?.shared ?? false,
        usersRoleId: existing?.usersRoleId ?? null,
      };
      await this.ensureRole(agent);
      added.push({ provider, name });
    }
    return added;
  }

  /** Recreates the role of any agent whose role was deleted in Discord. */
  async ensureRoles() {
    for (const agent of this.store.agents()) await this.ensureRole(agent);
  }

  /** Removes an agent and its role; a machine left with no agents is disconnected for good. */
  async remove(agent: Agent): Promise<{ machineRemoved: boolean }> {
    for (const roleId of [agent.roleId, agent.usersRoleId]) {
      const role = roleId ? await this.guild()?.roles.fetch(roleId).catch(() => null) : null;
      await role?.delete("Agent removed").catch(() => {});
    }
    this.store.removeAgent(agent.id);
    const machineRemoved = agent.deviceId !== LOCAL_DEVICE && !this.store.agentsForDevice(agent.deviceId).length;
    if (machineRemoved) this.store.removeDevice(agent.deviceId);
    return { machineRemoved };
  }

  setShared(agent: Agent, shared: boolean) {
    this.store.saveAgent({ ...agent, shared });
  }

  /** Lets one person ping the agent by giving them its users role, made on first use. */
  async shareWith(agent: Agent, userId: string) {
    const guild = this.guild();
    if (!guild) throw new Error("AgentDock isn't connected to the server yet.");
    let role = agent.usersRoleId ? await guild.roles.fetch(agent.usersRoleId).catch(() => null) : null;
    if (!role) {
      role = await guild.roles.create({ name: `${agent.name} · users`.slice(0, 100), mentionable: false, reason: "Who may use this agent" });
      this.store.saveAgent({ ...agent, usersRoleId: role.id });
    }
    const member = await guild.members.fetch(userId);
    await member.roles.add(role, `Shared ${agent.name}`);
  }

  async unshareWith(agent: Agent, userId: string): Promise<boolean> {
    const guild = this.guild();
    if (!guild || !agent.usersRoleId) return false;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member?.roles.cache.has(agent.usersRoleId)) return false;
    await member.roles.remove(agent.usersRoleId, `Stopped sharing ${agent.name}`);
    return true;
  }

  private async ensureRole(agent: Agent) {
    const guild = this.guild();
    if (!guild) return;
    const role = agent.roleId ? await guild.roles.fetch(agent.roleId).catch(() => null) : null;
    if (role) {
      if (!role.mentionable) await role.setMentionable(true).catch(() => {});
    } else {
      const created = await guild.roles.create({ name: agent.name, mentionable: true, reason: "AgentDock agent" });
      agent = { ...agent, roleId: created.id };
    }
    this.store.saveAgent(agent);
  }

  /** Two machines of the same person would both be "amy's Codex"; the second gets its machine name. */
  private uniqueName(name: string, label: string): string {
    const taken = new Set(this.store.agents().map((agent) => agent.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    const labelled = `${name} (${label})`;
    for (let n = 2; ; n++) {
      const candidate = n === 2 ? labelled : `${labelled} ${n}`;
      if (!taken.has(candidate.toLowerCase())) return candidate.slice(0, 100);
    }
  }
}
