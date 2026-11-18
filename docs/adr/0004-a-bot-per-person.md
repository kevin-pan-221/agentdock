# ADR 0004: A bot per person

Date: 2026-11-14. Status: accepted. Supersedes [ADR 0003](0003-router-and-connectors.md).

## Context

ADR 0003 had one bot relay every message between Discord and connectors on people's machines. That made the relay a server someone had to host, reach from the internet, and be trusted by: it decided approvals for every machine, saw every message, and when it was down nobody's agents worked.

## Decision

Each person runs their own Discord bot on their own machine. It holds their bot token, connects to Discord directly, and runs their agents in-process through the same runners as before. There is no relay, pairing, or connector protocol.

- **Setup is two manual steps, then automatic.** Discord has no API for creating bot accounts, so the person creates an application and copies its token. `agentdock setup` takes the token locally, enables the Message Content intent through the API, and derives the invite link from the token. Adding a bot to a server still needs someone with Manage Server.
- **The owner is the authority, with two settings.** Who may use the bot (just the owner, everyone in the server, or picked roles and people) and one level for what its agents may do (read only, ask first, edits OK, full), the same for everyone. The machine-side limit from ADR 0003 is gone, since nothing outside the owner's machine decides approvals any more; an optional `--max` cap set in the terminal stays, so a hijacked Discord account can't raise the level.
- **One bot, several agents.** A thread uses the bot's default agent until someone says `use codex` (or `codex: …`). Each agent keeps its own session per thread. Discord gives a bot one identity, so each agent is addressed through a mentionable role the bot creates and keeps in step with its agents (`@kpan-codex`). Nobody holds these roles; a mention is only a pointer. Another bot's alias role is recognised by matching its name to that bot's managed role, so shared-thread election still counts it. The bot's own agents can't hear each other through Discord, since a bot ignores its own messages, so the bot hands replies between them itself.
- **Bots work together through Discord itself.** Several bots mentioned in one message share one thread: the thread on that message, which Discord allows only one of, or, when the request was made outside a `#tasks` channel, a thread there that the lowest-ID bot opens and the others find by its link back. An agent hands work to another person's agent by mentioning that bot; the receiving bot treats it as a request from the person driving the thread (the last person to write there), so its owner's list decides, and it stops after three hand-offs in a row.
- **There is no central bot.** Every bot's `/help` shows the setup steps, and GitHub alerts belong to each bot: its owner connects repos with their own `gh` login, and alerts post in the channel they're set up in, through a webhook where the bot may make one (instant, no bot needed) or by polling while the bot runs.

## Consequences

Every user needs a Discord application, and a server gains one bot per person, each with its own `/agents`, `/status`, `/stop` and `/help`. A person's agents, and their polled alerts, are online only while their own machine runs the bot. Bots need message and thread permissions, plus Manage Roles for their agents' @name roles; Manage Webhooks in a channel is optional, for instant alerts there, and Manage Channels is optional, for creating the shared `#tasks` and `#alerts` channels. Bots share no state, so they agree on those channels by name alone, the oldest winning a tie; a bot that creates one at the same moment as another deletes its own copy while it's empty.
