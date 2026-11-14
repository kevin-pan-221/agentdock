<img src="assets/icon.svg" width="64" height="64" alt="">

# AgentDock

One Discord bot that routes work to everyone's coding agents. Each person connects the Claude Code, Codex or Antigravity on their own machine, and it shows up in the server as a pingable agent such as **@amy's Codex**. Ping it in a thread, watch its reply stream in, and approve what it does with buttons. Pull request activity from GitHub lands in `#alerts`.

Agents run on their owners' machines with their own logins. Those never leave the machine: AgentDock only passes the request, the reply, and approval clicks.

## Using it

Talk to agents like people. Ping one anywhere with what you want, e.g. `@amy's Codex fix the flaky login test`. AgentDock opens a `#tasks` post for it (or uses the post you're in), and the agent's reply streams in under its own name. Ping it again there to follow up; several agents can work in one post, and each sees what the others said.

A few short phrases are handled by AgentDock instead of the agent:

- `@bub stop`: stops it.
- `@bub status` or `@bub what are you doing?`: while it's working, how long and what it's doing (when it's idle, the agent answers itself).
- `@bub work in shieldy`, `@bub new directory my-app`, `@bub switch directory`: changes which directory it works in, in that post.

An agent's first post asks which directory to use (or offers to make a new one); after that, a new post continues where it last worked, and the reply says so.

When an agent wants to run a command or change files, **its owner** gets an "Approval needed" card (it's their machine) and answers in the post: **yes**, **no**, or **always** (stop asking for that kind of action in this task). Questions come as a "Your input is needed" card for its owner and whoever pinged it: reply with an option's number or your own answer. If two cards are waiting, use Discord's Reply on the one you mean.

Five commands cover the rest; `/help` lists the phrases above.

- `/agents`: your agents and the ones shared with you, what they're doing, and **Connect a machine**. Pick one of yours to change its model, permissions (Ask / Edits / Full; only for your own requests), sharing (only you, people you pick, or everyone with the role), name, or to remove it; it also shows its plan usage.
- `/status`: the agents in this post, every agent at work, or one agent (`agent:`).
- `/stop`: stops the agents in this post.
- `/help`
- `/alerts`: GitHub pull request alerts (owner only).

## Connecting your agents

1. Get the AgentDock User role from the server's owner.
2. Run `/agents` and press **Connect a machine**. AgentDock shows you a command with a one-time code.
3. Run that command on your machine, in the folder that holds your repos. It finds the Claude Code, Codex and Antigravity you have and asks which to share.
4. Your agents appear in the server. Keep the command running; next time, `agentdock start` reconnects.

**You decide what agents may do on your machine.** `connect` asks, or takes `--allow`: `read` (look at files and answer), `edits` (also change files, never run commands) or `full` (also run commands, each approved in Discord; the default). Your machine enforces this itself, so nothing approved in Discord, and nobody running AgentDock, can go beyond it. `agentdock start --allow …` changes it later. With `full`, you are trusting whoever runs AgentDock: approvals are decided there.

**Antigravity** needs Google's runtime and a Google sign-in on your machine: `agentdock install antigravity` downloads the runtime (about 110 MB; skipped if Agent Director already installed it), and `agentdock login antigravity` signs you in in your browser. `connect` offers the sign-in if you haven't yet. AgentDock keeps its own Antigravity profile in `~/.agentdock/antigravity`, separate from any other app's.

Agents are named after you (your server nickname, or your Discord name), e.g. **Amy's Codex**, and answer only to you until you share them in `/agents`. Each folder inside the projects folder is a directory it can work in; agents can't reach anything outside it.

## Running AgentDock

AgentDock runs on the server owner's machine (or any always-on host) with Node 22.13+.

1. Create a Discord application at <https://discord.com/developers/applications>. Under **Bot**, reset and copy the token, and turn on **Message Content Intent**.
2. Invite it with the `bot` and `applications.commands` scopes and permissions `327222905872` (View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Manage Threads, Manage Channels, Manage Roles, Manage Webhooks, Embed Links, Read Message History).
3. Configure and start it:

   ```sh
   npm ci
   cp .env.example .env   # paste in DISCORD_TOKEN, and set PROJECTS_DIR for your own agents
   npm start
   ```

The owner is whoever owns the bot application; the server is the one you invited it to. AgentDock creates `#tasks`, `#alerts`, and the **AgentDock User** role, and runs the owner's own Claude Code and Codex in-process (`LOCAL_AGENTS`), so the owner doesn't need the connector.

### Letting other machines connect

Connectors reach AgentDock on `PORT` (8787), which only listens on this machine by default. To let others connect, put an HTTPS tunnel or reverse proxy in front of it, for example `tailscale funnel 8787` or `cloudflared tunnel --url http://localhost:8787`, and set `PUBLIC_URL` to the address it gives you. Set `CONNECT_COMMAND` to how others run the connector once it's published (e.g. `npx @you/agentdock`).

### Access

Give someone the **AgentDock User** role and they can open tasks, connect their own agents, and ping agents shared with them. Take it away and all of that stops. Anyone with Discord's Manage Roles permission can hand out the role, so keep that permission tight. Only the owner manages `/alerts`.

### Pull request alerts

`/alerts connect repo:` with the repository's GitHub link (or `owner/name`) posts its pull request activity (opened, merged, closed, reviews, review comments) to `#alerts`. If the owner's GitHub login (`gh`) is an admin of the repo, AgentDock adds a webhook and alerts are instant (it may first ask you to run `gh auth refresh -s admin:repo_hook`). For any other repo it can read, public ones included, AgentDock watches it instead and posts within a few minutes, catching up on what it missed after a restart. `/alerts list` shows which is which; `/alerts disconnect` stops either.

## Notes

- Claude Code asks before every tool that needs permission; Codex runs in its `workspace-write` sandbox and asks before anything outside it. **Approve for this task** lasts until AgentDock or the connector restarts, and is never saved to agent settings.
- If AgentDock restarts mid-task, that agent's turn is marked stopped; ping it to continue its session.
- `.env`, `.data/`, and `~/.agentdock/` (including the Antigravity sign-in) hold secrets and local state. Only one AgentDock can run per data folder.

## Development

```sh
npm run check   # lint, typecheck and tests
npm run dev     # restarts on changes
```

See [ADR 0003](docs/adr/0003-router-and-connectors.md) for how AgentDock and connectors fit together.
