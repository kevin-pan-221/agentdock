<img src="assets/icon.svg" width="64" height="64" alt="">

# AgentDock

Your own Discord bot for the coding agents on your machine. Mention it in a server with what you want done, and your Claude Code, Codex or Antigravity does it, answering in a thread like another person would.

Each person runs their own bot on their own machine, with their own agent logins. Nothing passes through a shared server: your bot talks to Discord directly, and your logins never leave your machine.

## Getting your bot

You need Node 22.13+ and at least one agent installed and signed in (`claude`, `codex`, or Antigravity).

There's nothing to install first: `npx` fetches AgentDock and runs it.

```sh
npx github:kevin-pan-221/agentdock setup
```

The first run downloads about 35 MB; after that it starts in a second. Every command below starts with `npx github:kevin-pan-221/agentdock`; AgentDock's own messages print the full command to copy.

1. Open <https://discord.com/developers/applications> and click **New Application**. Its name is what people will @mention.
2. Go to **Bot**, click **Reset Token**, and copy the token.
3. Run `npx github:kevin-pan-221/agentdock setup` and paste the token when asked. It's saved only on your machine (`~/.agentdock/bot.json`, readable only by you). Setup checks the token, turns on the one Discord setting the bot needs, finds your agents (and tells you if Claude Code still needs `/login`), asks which folder holds your repos (it suggests `~/code`, `~/Projects` or similar if you have one; each folder inside it is a directory agents can work in, and if you pick a single repo, that repo is the only one), who may use your bot and what its agents may do, and prints an invite link.
4. Open the invite link to add your bot to a server. That needs the Manage Server permission there; otherwise send the link to someone who has it. The bot asks to read and send messages, create threads, manage roles (only to give each of its agents an @name role, below) and manage channels (only to create the shared `#tasks` and `#alerts` when the server has none).
5. Run `npx github:kevin-pan-221/agentdock start`. Your bot is online while that's running; stop it with Ctrl+C.

Discord doesn't let one bot create another, so steps 1 and 2 are done by hand; everything after is automatic. Every AgentDock bot's `/help` shows these steps, so anyone in the server can follow them.

**Claude Code** and **Codex** are used as you've installed them: AgentDock runs your own `claude` and `codex`, with their logins. Install them first if you want your bot to use them (AgentDock looks on your PATH and where installers and nvm put them; `--claude-path` and `--codex-path` point to them otherwise). For Claude, AgentDock also adds Anthropic's Agent SDK to `~/.agentdock` the first time (about 60 MB, a few seconds), without the copy of Claude Code it would otherwise bundle.

**Antigravity** needs Google's runtime and sign-in: `npx github:kevin-pan-221/agentdock install antigravity` (about 110 MB; skipped if Agent Director already installed it) and `npx github:kevin-pan-221/agentdock login antigravity`.

**Shorter commands:** install AgentDock once with `npm install -g github:kevin-pan-221/agentdock`, and then `agentdock setup`, `agentdock start` and the rest work as plain commands.

## Talking to it

Mention your bot anywhere with what you want, e.g. `@amy-agents fix the flaky login test`. It answers in a thread, and every task gets its own:

- Every AgentDock bot in a server shares one `#tasks` and one `#alerts` channel, found by name. When a bot starts or joins a server and one is missing, it creates it with the Manage Channels permission the invite asks for. A bot added before the invite asked for it needs that permission granted to its role once (Server Settings → Roles); without it, its owner sees what's missing in the bot's log and in `/agents settings`. When several channels share the name, every bot uses the oldest.
- With a `#tasks` channel, tasks are threads there. Ask in `#tasks` and the thread starts on your message; ask anywhere else and the thread opens in `#tasks` with a link back. Without one, the thread starts on your message.
- Without one, the thread starts on your message.

Mention it again in the thread to follow up. Mention two bots in one message and both work in that same thread. A bot's agents work in as many threads at once as you like: Claude in two, or Antigravity in one and Claude in another. Picking the bot's role from autocomplete (it has the same name) works too.

Your request gets a ✅ when an agent starts on it, or ⏳ if the agent is still busy in that thread (it swaps to ✅ when your turn comes).

A few short phrases are handled by the bot itself rather than passed to the agent:

- `thanks`, `nice work`, `lgtm` and the like: a ❤️, without spending an agent turn on it.

- `stop`: stops it.
- `status` or `what are you doing?`: while it's working, how long and what it's doing.
- `use codex`, or `codex: fix the test`: which agent answers in this thread (Claude Code, Codex or Antigravity). `codex and antigravity: compare approaches` gives the request to both, side by side in the same thread.
- `work in shieldy`, `new directory my-app`, `switch directory`: where it works in this thread.

Each folder inside your projects folder is a directory, and each task thread works in one: the one its first request names ("fix the login bug in shieldy"), or the only one there is. Otherwise the bot asks once in the thread, and you reply with a name, `new my-app`, or `none` for work that needs no repo (questions, conversations), which runs in an empty scratch folder. Every agent in the thread works in that directory, however many you bring in; only `work in …` moves the thread. Agents start in that directory; at the Full level an agent can still run commands that reach outside it, so pick a lower level if that matters.

When an agent wants to run a command or change files, you and whoever asked get an "Approval needed" card and answer in the thread: **yes**, **no**, or **always**. Questions from the agent work the same way: reply with an option's number or your own words.

Each agent also gets its own @name in the server, from the bot's name without "agents": `kpan-agents` brings `@kpan-claude`, `@kpan-codex` and `@kpan-antigravity`, one for each agent picked at setup. Mention one to go straight to that agent; start with two (`@kpan-codex @kpan-antigravity review this`) and both work in one thread. Agents named later in the message are only referred to: in `@kpan-codex work with @kpan-antigravity on the PRs`, Codex leads and brings Antigravity in by mentioning it. The same goes for other people's bots. These are roles nobody holds, so mentioning one notifies no one. A bot added before this needs the Manage Roles permission granted once (Server Settings → Roles → its role), then a restart.

A bot's own agents work together too: each knows the others on its bot by their @names, and when one mentions another in a finished reply, the bot hands it the reply in the same thread. With more than one of a bot's agents in a thread, each message starts with the agent's name.

Several people's bots can work in one thread: mention each, or have one agent mention another's bot to hand it something. A bot brought in by another bot works for the person driving that thread, so it answers only if that person is on its owner's list; bots hand off at most three times in a row before a person has to step in.

Anything that looks like a token, key or password is masked before the bot posts it, and the bot's own token always is. That catches the common shapes, not every secret.

## Who can use your bot, and what its agents may do

`/agents settings` on your bot (and setup) asks two things, which apply to everyone alike, you included:

- **Who can use it:** just you, everyone in the server, or roles and people you pick.
- **What agents may do:**
  - **Read only:** look at files and answer. Tools that change anything aren't given to the agent at all.
  - **Ask first** (the default): every command and file change needs approval in the thread.
  - **Edits OK:** file changes go ahead; commands still ask.
  - **Full:** never asks.

When something needs approval, you or whoever asked answers in the thread. The same panel picks each agent's model and which one answers by default, and shows plan usage.

To turn one agent off without removing it, use `/agents disable agent:@kpan-codex`; `/agents enable agent:@kpan-codex` turns it back on. Only you, the owner, can do this. It stays off across restarts and keeps its model, sessions and @name. While it's off, requests that name it are told so, requests that name no agent go to one that's on, and other agents can't hand it work; anything it was already working on, or had queued, still finishes.

As a safety net in case your Discord account is ever taken over, `npx github:kevin-pan-221/agentdock start --max edits` (or `read`, `ask`) caps the level on your machine, so nothing set in Discord goes beyond it. `--max full` removes the cap.

Other commands: `/status`, `/stop`, `/help`, `/alerts`.

While an agent works, the bot shows a small card: the agent, its model, the directory, and what it's doing in plain words ("running tests"), never the command itself. It ends as Done, Stopped or Couldn't finish, with the time taken.

## GitHub alerts

`/alerts connect repo:<GitHub link> channel:#alerts` posts a repository's pull request activity (opened, merged, closed, reviews, review comments) in the channel or thread you pick, usually the shared `#alerts`. A repo posts in one place: to move it, `/alerts disconnect` it and connect it again with the new channel. It uses your `gh` login on your machine, so only you, the bot's owner, can set it up.

Instant alerts need two separate things, one on each side:

- **Discord:** your bot needs the **Manage Webhooks** permission in that channel (for a thread, in the channel it's in). The invite doesn't ask for it, since it lets a bot post under any name; a server admin can grant it to your bot's role in Server Settings → Roles, or for one channel in its Edit Channel → Permissions. Being an admin of the repo on GitHub doesn't grant it.
- **GitHub:** your `gh` login must be an admin of the repo, with the webhook scope (`gh auth refresh -s admin:repo_hook`).

With both, GitHub posts straight to Discord: alerts arrive instantly, even while your bot is offline. Otherwise, including other people's public repos, your bot checks the repo every couple of minutes while it runs and catches up on what it missed after a restart, and `/alerts connect` says which side is missing what. Run it again with the same channel once that's fixed to switch to instant alerts; nothing is posted twice.

`/alerts list` shows which is which; `/alerts disconnect` stops either.

## Notes

- Agents run as you, on your machine. Only add people you'd let work in your repositories.
- If your bot restarts mid-task, that turn is marked stopped; mention the bot to continue its session.
- `~/.agentdock/` holds your bot token, settings, state and Antigravity sign-in. Set `AGENTDOCK_HOME` to run a second bot with its own.

## Development

```sh
npm run check   # lint, typecheck and tests
```

See [ADR 0004](docs/adr/0004-a-bot-per-person.md) for why each person runs their own bot.
