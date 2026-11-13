# ADR 0002: One local process for v1

Date: 2026-11-13. Status: accepted. Supersedes [ADR 0001](0001-local-discord-agents.md) for v1.

## Context

ADR 0001 proposed a hosted control service plus a connector on each machine, joined by an outbound WebSocket. That design fits several machines and several people, but v1 has one owner, one server, and one machine with the agents signed in. The hosted pieces (Postgres, pairing, device credentials, the relay protocol) added most of the code and none of the behavior v1 needs.

## Decision

The bot is a single Node process that runs on the machine with the agents. It connects to Discord as a normal bot and drives the agents directly: Claude Code through the Claude Agent SDK, Codex through `codex app-server` over stdio. Agent logins stay where the CLIs keep them; the bot never reads them.

- State is a local SQLite file: setup IDs, each task's project, agent and session, and alert hooks.
- Agents run only in a folder directly inside `PROJECTS_DIR`, picked from a menu. Discord input never supplies a path, executable, or environment variable.
- Access is a Discord role, AgentDock User, so it's given and taken away with Discord's own tools. Role holders can start tasks, answer questions, and approve actions in tasks they started; the owner can approve anywhere and alone manages alerts.
- GitHub alerts use a Discord channel webhook's `/github` endpoint, registered on the repository with the owner's `gh` login. Nothing has to be reachable from the internet.

## Consequences

The bot only works while that machine is on and the process is running, and it serves one machine. If several machines or a hosted bot are needed later, ADR 0001 and the [connector protocol draft](../connector-protocol-v1.md) are the starting point: the provider runners (`src/agents`) already sit behind one interface and would move into the connector unchanged.
