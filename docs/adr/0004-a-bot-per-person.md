# ADR 0004: A bot per person

Date: 2026-11-14. Status: accepted. Supersedes [ADR 0003](0003-router-and-connectors.md).

## Context

ADR 0003 had one bot relay every message between Discord and connectors on people's machines. That made the relay a server someone had to host, reach from the internet, and be trusted by: it decided approvals for every machine, saw every message, and when it was down nobody's agents worked.

## Decision

Each person runs their own Discord bot on their own machine. It holds their bot token, connects to Discord directly, and runs their agents in-process through the same runners as before. There is no relay, pairing, or connector protocol.

- **Setup is two manual steps, then automatic.** Discord has no API for creating bot accounts, so the person creates an application and copies its token. `agentdock setup` takes the token locally, enables the Message Content intent through the API, and derives the invite link from the token. Adding a bot to a server still needs someone with Manage Server.
- **The owner is the authority.** Access is the roles and people the owner picks in the bot's own `/agents` panel; approvals always go to the owner. No other party can approve anything on their machine.
- **One bot, several agents.** A thread uses the bot's default agent until someone says `use codex` (or `codex: …`). Each agent keeps its own session per thread.
- **Bots work together through Discord itself.** An agent hands work to another person's agent by mentioning that bot. The receiving bot accepts only bots its owner allowed, never applies the owner's automatic approvals to them, and stops after three hand-offs in a row.
- **The central bot is optional and light.** It shows the setup steps, keeps the shared channels, and posts GitHub alerts. It carries no agent traffic.

## Consequences

Every user needs a Discord application, and a server gains one bot per person, each with its own `/agents`, `/status`, `/stop` and `/help`. A person's agents are online only while their own machine runs the bot. Bots need only message and thread permissions; nothing administrative.
