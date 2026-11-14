# ADR 0003: AgentDock routes to connected machines

Date: 2026-11-13. Status: accepted. Supersedes [ADR 0002](0002-local-single-process.md).

## Context

ADR 0002 ran one owner's agents in one process. The server now has several people, each with their own Claude Code or Codex login on their own machine, who want to ping each other's agents in shared threads. Discord offers no API for creating bot accounts, so a bot per agent would mean everyone creating applications by hand in the developer portal.

## Decision

AgentDock is the only bot. Each person runs a small connector (`agentdock connect`) on their machine, which opens an outbound WebSocket to AgentDock and runs that machine's agents through the same runners AgentDock uses for its owner's in-process agents.

- **Agents are roles.** Each connected agent gets a mentionable role with its name; `@amy's Codex` is a role mention. Replies go through a channel webhook with the agent's name, so each agent reads like its own bot.
- **Pairing.** `/agents connect` hands out a one-time code (10 minutes). The connector trades it for a token that it keeps in `~/.agentdock/` (mode 600); AgentDock stores only its hash. Removing a machine's last agent forgets the token.
- **The fence stays on the machine.** Connectors report project names, never paths, and resolve a name to a folder themselves, inside their projects folder only.
- **The machine has the last word.** Approvals are decided on AgentDock, which a connector can't verify, so each connector enforces a ceiling of its own (`read`, `edits` or `full`): tools above it are withheld from the CLI and requests above it are refused before AgentDock is asked.
- **Owners decide.** An agent answers only to its owner until shared, with everyone or with the holders of its own users role, and its approvals always go to its owner, never to AgentDock's owner.
- **Context.** AgentDock reads thread messages (Message Content intent) and gives each pinged agent what was said since it last looked, so agents can follow each other.

## Consequences

AgentDock must be reachable from connectors, so beyond one machine it needs a tunnel or a host with HTTPS (`PUBLIC_URL`). Turns don't survive a dropped connection or restart; the agent's session does, so the next ping continues it. ADR 0001's hosted-service ideas (device keys, multiple servers) remain options if this outgrows one server.
