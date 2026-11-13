<img src="assets/icon.svg" width="64" height="64" alt="">

# Agent Discord

A Discord bot that runs **your own** Claude Code and Codex agents on **your own machine**. Start a task from Discord, watch the agent's reply stream into a thread, and answer its questions and approval requests with buttons. Pull request activity from GitHub lands in `#alerts`.

The bot runs on the machine that has the agents installed and signed in. Agent logins never leave it: the bot drives the Claude Agent SDK and `codex app-server` locally, and only Discord messages go over the network.

## Setup

1. Install and sign in to the agents you want to use: `claude` (Claude Code) and/or `codex`. Install the GitHub CLI and run `gh auth login` if you want alerts.
2. Create a Discord application at <https://discord.com/developers/applications>. Under **Bot**, reset and copy the token. No privileged intents are needed.
3. Invite the bot with the `bot` and `applications.commands` scopes and these permissions: View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Manage Threads, Manage Channels, Manage Roles, Manage Webhooks, Embed Links, Read Message History.
4. Configure and start it (Node 22.13+):

   ```sh
   npm ci
   cp .env.example .env   # then paste in DISCORD_TOKEN
   npm start
   ```

The owner is whoever owns the bot application in the developer portal, and the server is the one you invited it to; set `OWNER_DISCORD_ID` or `GUILD_ID` in `.env` to override either. On first start the bot creates a `#tasks` forum (or a text channel where forums aren't available), `#alerts`, and an **AgentDock User** role, and registers its slash commands.

## Using it

1. Set `PROJECTS_DIR` in `.env` to the folder that holds your repos, e.g. `~/code`. Every folder inside it is a project you can pick; clone a repo there and it shows up. Agents only ever work in one of these folders.
2. Run `/task` (or make a post in `#tasks` yourself). The post opens with a card for picking the project and the agent.
3. Mention the bot with what you want: `@bot fix the flaky login test`. That starts the agent and names the post. The bot only reads messages that mention it.
4. Mention it again to follow up in the same session. Messages sent while it's working wait (⏳) and go in together when it finishes.

When the agent wants to run a command or change files, approve or deny it with the buttons. **Approve for this task** stops it asking again for the same kind of action in that task (until the bot restarts); nothing is saved to your agent settings. Questions from the agent show their options as buttons, with **Other…** for a typed answer.

`/stop` stops the agent in the current post. `/status` shows the current task, or every running task. Post tags show each task's agent and state: New, Working, Needs you, Done, Stopped, Failed.

### Access

Give someone the **AgentDock User** role (Server Settings → Members, or right-click them → Roles) and they can start tasks, follow up, answer the agent's questions, and approve or deny actions in tasks they started. Take the role away and they lose all of that at once. You, the owner, can approve in any task and are the only one who can manage alerts. Anyone with Discord's Manage Roles permission can hand out the role, so keep that permission to people you trust.

Agents run on your machine as you, so only give the role to people you'd let run commands in your projects.

### Pull request alerts

`/alerts connect repo:owner/name` adds a webhook to the GitHub repository (through your `gh` login) that posts pull request, review, and review comment activity to `#alerts`. You need admin access to the repository; if GitHub refuses, run `gh auth refresh -s admin:repo_hook`. `/alerts disconnect` removes it.

## Notes

- Agents run as you, with your permissions, in the project folder. Claude Code asks before every tool that needs permission; Codex runs in its `workspace-write` sandbox and asks before anything outside it.
- If the bot restarts mid-task, that task is marked Stopped; mention the bot to continue where it left off.
- `.env` and `.data/` hold secrets and local state. Both are gitignored.

## Development

```sh
npm run check   # lint, typecheck and tests
npm run dev     # restarts on changes
```

See [ADR 0002](docs/adr/0002-local-single-process.md) for why this is one local process.
