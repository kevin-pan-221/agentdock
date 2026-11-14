<img src="assets/icon.svg" width="64" height="64" alt="">

# AgentDock

One Discord bot that routes work to everyone's coding agents. Each person connects the Claude Code, Codex or Antigravity on their own machine, and it shows up in the server as a pingable agent such as **@amy's Codex**. Ping it in a thread, watch its reply stream in, and approve what it does with buttons. Pull request activity from GitHub lands in `#alerts`.

Agents run on their owners' machines with their own logins. Those never leave the machine: AgentDock only passes the request, the reply, and approval clicks.

## Using it

1. Run `/task` to open a post in `#tasks`. Agents only work in `#tasks`: ping one anywhere else and AgentDock opens a `#tasks` post with your request and links to it.
2. Ping an agent with what you want: `@amy's Codex fix the flaky login test`. If its machine has several directories, it asks which one first; the list also offers **➕ New directory…** to start an empty one.
3. Its reply streams into the thread under its own name. Ping it again to follow up; pings sent while it's working go in together when it finishes.
4. Ping another agent in the same thread, say `@kevin.pan's Claude review what Codex changed`. Every agent sees what was said in the thread since it last looked, including other agents' replies, and keeps its own session.

When an agent wants to run a command or change files, **its owner** gets an "Approval needed" card (it's their machine) and answers in the thread: **yes**, **no**, or **always** (stop asking for that kind of action in this task). To skip that for your own requests, `/agents permissions agent:… level:` takes **Ask** (the default), **Edits** (file changes go ahead, commands ask) or **Full** (never asks). It only applies when you ping your own agent; requests from people you've shared it with still ask you. Questions come as a "Your input is needed" card for its owner and whoever pinged it: reply with an option's number or your own answer. If two cards are waiting, use Discord's Reply on the one you mean; otherwise a reply answers the newest.

Each agent's directory is set per post, and every reply names it. `/directory agent:…` switches it, or makes a new one (an empty git repo in the machine's projects folder); the agent then starts a fresh session there, with the post so far as context.

`/status agent:…` shows one agent: its machine and whether it's online, its model, permission level and sharing, the threads it's working in now, and its recent threads.

`/stop` stops the agents working in a thread. `/status` shows them, or every thread with an agent at work.

## Connecting your agents

1. Get the AgentDock User role from the server's owner.
2. Run `/agents connect`. AgentDock shows you a command with a one-time code.
3. Run that command on your machine, in the folder that holds your repos. It finds the Claude Code, Codex and Antigravity you have and asks which to share.
4. Your agents appear in the server. Keep the command running; next time, `agentdock start` reconnects.

**Antigravity** needs Google's runtime and a Google sign-in on your machine: `agentdock install antigravity` downloads the runtime (about 110 MB; skipped if Agent Director already installed it), and `agentdock login antigravity` signs you in in your browser. `connect` offers the sign-in if you haven't yet. AgentDock keeps its own Antigravity profile in `~/.agentdock/antigravity`, separate from any other app's.

Agents are named after you (your server nickname, or your Discord name), e.g. **Amy's Codex**. They answer only to you until you share them:

- `/agents share agent:… user:@cat` lets one person ping it. They get the agent's **· users** role, which you can also hand out or take away in Discord.
- `/agents share agent:…` with no person shares it with everyone who has the AgentDock User role.
- `/agents unshare` undoes either. Approvals always come to you, whoever pinged.

`/agents model agent:… model:…` picks the model it uses, from the ones its machine's login offers (autocompleted), or `default`. `/agents usage` shows how much of your Claude Code and Codex plan limits are used, per window, with when each resets; Antigravity doesn't report usage yet.

`/agents list` shows every agent, whether it's online, who it's shared with, and its model. `/agents rename` gives one a new name; `/agents remove` deletes one. Each folder inside the projects folder is a project; agents can't reach anything outside it.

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
