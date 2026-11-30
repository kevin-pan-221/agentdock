# AgentDock

Your own Discord bot for the coding agents on your machine. Mention it with what you want done, and your Claude Code, Codex or Antigravity does it, answering in a thread like a teammate.

Each person runs their own bot on their own machine, with their own agent logins. There's no shared server: your bot talks to Discord directly.

## Setup

You need Node 22.13+ and at least one agent installed and signed in: Claude Code, Codex or Antigravity (see [agent setup](#agent-setup)). Do this before setup, which only offers the agents it finds.

1. At <https://discord.com/developers/applications>, click **New Application** (its name is what people @mention), then under **Bot**, **Reset Token** and copy it.
2. Run setup and paste the token. It stays on your machine, in `~/.agentdock/`.
   ```sh
   npx github:kevin-pan-221/agentdock setup
   ```
   Setup finds your agents, asks which folder holds your repos, who may use the bot and what its agents may do, and prints an invite link.
3. Open the invite link to add the bot to a server (needs Manage Server there). To see it again later, run `npx github:kevin-pan-221/agentdock invite`.
4. Start it. It's online while this runs.
   ```sh
   npx github:kevin-pan-221/agentdock start
   ```

Each start fetches the latest version. To type plain `agentdock` instead, run `npm install -g github:kevin-pan-221/agentdock` once.

### Agent setup

- **Claude Code:** install it and sign in by following [Anthropic's quickstart](https://code.claude.com/docs/en/quickstart).
- **Codex:** install it and sign in by following [OpenAI's Codex CLI guide](https://learn.chatgpt.com/docs/codex/cli).
- **Antigravity:** AgentDock installs Google's runtime (about 110 MB) and signs you in with your Google account in the browser:
  ```sh
  npx github:kevin-pan-221/agentdock install antigravity
  npx github:kevin-pan-221/agentdock login antigravity
  ```
  If Google's `agy` CLI is installed and signed in, AgentDock uses it instead and skips both steps. That's also the way on Intel Macs, where Google's runtime hangs before it can show the sign-in page. Headless `agy` can't pause to ask, so when it's refused a command or file change, the bot asks in the thread afterwards and carries on once you approve.

To add an agent after setup, install it, run `setup` again (Enter keeps the saved token), then restart the bot.

### Git and GitHub

Agents commit, pull, push and open pull requests as you, with your machine's `git` and GitHub CLI (`gh`). Nobody is there to type a password, so a push that prompts just hangs. Set them up once:

```sh
gh auth login        # GitHub.com, then HTTPS (or SSH, if you use SSH keys)
gh auth setup-git    # lets git push and pull over HTTPS with that login
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

With SSH remotes, keep your key in the agent (on macOS, `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`). To check, run `gh auth status` and, in one of your repos, `git push --dry-run`: neither should ask for anything.

## Using it

- **Ask:** mention the bot with a request, like `@kpan-agents fix the flaky login test`. Each task gets a thread in the shared `#tasks` channel; mention it again there to follow up.
- **Pick an agent:** each agent has its own @name, like `@kpan-codex`. Every agent you @mention joins the task's thread, yours or anyone's (`@kpan-codex work with @amy-antigravity on this`). The first named leads: it briefs the others, who start on their part when it does and report back to it, and it gives you one summary at the end. You can also mention one agent and ask it to use the others. Other people's agents work on their own machines, so they share work through git: each pushes its part to its own branch, and the lead merges it once the report names a pushed commit and a passing check. If a helper posts nothing within 3 minutes of its brief (its bot may be offline), or finishes without reporting, the lead is told once and carries on; these check-ins don't survive a restart of your bot. To name an agent without bringing it in, leave off the @.
- **Directory:** each thread works in one directory, a folder in your repos folder. Name it in the first message with `dir:web`, or `repo:owner/web` to work in that machine's copy and clone it if it has none, and every agent that message mentions starts there; a name the machine lacks gets told so, with close matches. Otherwise, unless there's only one, the bot asks in the thread: reply with a number from its list, a directory's exact name, `none` for work that needs no repo, `new my-app`, or `clone owner/repo` to copy a GitHub repo onto that machine first. An agent joining from someone else's bot works where the others do when its machine has a directory of that name; otherwise it asks too, and since each bot numbers its own list, answer it with its @name first (`@amy-antigravity 3`).
- **Files:** attach images, PDFs or other files to a request and the agent gets them, saved in `.agentdock/uploads/` in the thread's directory (git ignores it). Agents can post files from their directory too, up to 10 MB each, but never hidden files or anything outside it.
- **Approvals and questions:** answer in the thread with `yes`, `no` or `always`, an option's number, or your own words.
- **Phrases the bot handles itself:** `stop`, `status`, `thanks`, `settings`, `switch directory`.
- **Other people's bots** work the same way, in the same threads. Agents hand work to each other by mentioning them, for as long as the task needs; a chain works for whoever started it, with their access, and pauses for a person only after 25 hand-offs in a row. On one machine, one agent at a time changes a directory; the next waits its turn.

A card shows which agent and model is working, in which directory, and what it's doing, never the raw commands. Anything that looks like a secret is masked before it's posted.

## Settings

Mention the bot with `settings` (`@kpan-agents settings`), or an agent with it (`@kpan-codex settings`) for just that agent, and click the button to open the settings privately. `/agents settings` opens the same panel. It sets, for everyone alike:

- **Who can use the bot:** just you, everyone, or roles and people you pick.
- **What agents may do:** Read only, Ask first (the default), Edits OK, or Full.
- Under **Each agent**: its model, which agent answers by default, and who can use that agent, if it should differ from the bot (say, Antigravity open to everyone while Claude Code stays just you).
- Plan usage.

`/agents disable agent:@kpan-codex` turns one agent off, keeping its setup; `/agents enable` turns it back on. `/agents rename name:orbit` makes the agents `@orbit-codex` and so on, and the bot `orbit-agents` in each server (the username itself only changes in the developer portal); renaming to the bot's own name undoes it. `start --max edits` caps the level on your machine, so nothing set in Discord can go beyond it.

Other commands: `/status`, `/stop`, `/help`, `/alerts`.

## GitHub alerts

`/alerts connect repo:<link> channel:#alerts` posts a repo's pull requests (opened, merged, reviews), issues (opened, closed) and new commits to the channel you pick, using your `gh` login. A repo connected before issues and commits were included picks them up when you run `/alerts connect` for it again. Alerts are instant when the bot has **Manage Webhooks** (the invite asks for it) and your login is an admin of the repo (`gh auth refresh -s admin:repo_hook`); otherwise the bot checks every couple of minutes while it runs, and says which side is missing what. `/alerts list` and `/alerts disconnect` manage them.

## Good to know

- Agents run as you, on your machine. Only let in people you'd trust in your repos, and at the Full level an agent can run commands outside its directory.
- The invite asks for Manage Roles (for the agents' @names), Manage Channels (to create `#tasks` and `#alerts` if missing), Manage Webhooks (for instant GitHub alerts) and Attach Files (for files agents post). A bot added before then needs them granted to its role once.
- Claude Code and Codex are used as you've installed them. For Claude, AgentDock adds Anthropic's Agent SDK to `~/.agentdock` the first time (about 60 MB).
- Set `AGENTDOCK_HOME` to run a second bot with its own settings.
- The bot logs what happens (what started each turn, hand-offs, waits, approvals, timings; never what anyone wrote) to `~/.agentdock/logs/`, one JSON line per event, for when you want to see what your agents did. The terminal running the bot shows the same as it happens, with each step in plain words.

## Development

```sh
npm run check   # lint, typecheck and tests
```
