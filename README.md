# AgentDock

Your own Discord bot for the coding agents on your machine. Mention it with what you want done, and your Claude Code, Codex or Antigravity does it, answering in a thread like a teammate.

```
you         @nova-agents dir:web the login page 500s since this morning, can you fix it?
nova-codex  Found it: the session cookie lost its domain in the last deploy. Fixed in
            web/src/auth.ts, tests pass, pushed to fix/login-500.
```

- **Your machine, your logins.** Each person runs their own bot, with their own agents and subscriptions. There's no shared server: your bot talks to Discord directly.
- **Agents work together.** Mention several agents, yours or a friend's, and the first one leads: it splits the work, the others report back, and you get one summary.
- **You stay in control.** Agents ask before they change things (unless you say otherwise), you choose who may use them, and anything that looks like a secret is masked before it's posted.

## Set up

You need Node 22.13+ and at least one agent installed and signed in: Claude Code, Codex or Antigravity ([agent setup](#agent-setup)). Setup only offers the agents it finds, so do this first.

1. **Create the bot.** At <https://discord.com/developers/applications>, click **New Application**. Its name is what people @mention: `nova-agents` gives you `@nova-agents`, with agents `@nova-codex`, `@nova-claude` and so on. Then under **Bot**, click **Reset Token** and copy it.
2. **Run setup** and paste the token when asked. It stays on your machine, in `~/.agentdock/`.
   ```sh
   npx github:kevin-pan-221/agentdock setup
   ```
   Setup finds your agents, asks which folder holds your repos, who may use the bot and what its agents may do, and prints an invite link.
3. **Invite it** with that link, to a server where you have Manage Server. `npx github:kevin-pan-221/agentdock invite` shows the link again.
4. **Start it.** The bot is online while this runs.
   ```sh
   npx github:kevin-pan-221/agentdock start
   ```

Each start fetches the latest version. To type plain `agentdock` instead, run `npm install -g github:kevin-pan-221/agentdock` once.

### Agent setup

- **Claude Code:** install it and sign in with [Anthropic's quickstart](https://code.claude.com/docs/en/quickstart).
- **Codex:** install it and sign in with [OpenAI's Codex CLI guide](https://learn.chatgpt.com/docs/codex/cli).
- **Antigravity:** AgentDock installs Google's runtime (about 110 MB) and signs you in with your Google account in the browser:
  ```sh
  npx github:kevin-pan-221/agentdock install antigravity
  npx github:kevin-pan-221/agentdock login antigravity
  ```
  If Google's `agy` CLI is installed and signed in, AgentDock uses it instead and you can skip both steps. That's also the way on Intel Macs, where Google's runtime hangs before showing its sign-in page. Headless `agy` can't stop to ask, so when it's refused a command or file change, the bot asks in the thread afterwards and carries on once you approve.

To add an agent later, install it, run `setup` again (Enter keeps the saved token) and restart the bot.

### Let agents push to GitHub

Agents commit, push and open pull requests as you, with your machine's `git` and GitHub CLI (`gh`). Nobody is there to type a password, so a push that prompts just hangs. Set them up once:

```sh
gh auth login        # GitHub.com, then HTTPS (or SSH, if you use SSH keys)
gh auth setup-git    # lets git push and pull over HTTPS with that login
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

With SSH remotes, keep your key in the agent (on macOS, `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`). To check, run `gh auth status` and, in one of your repos, `git push --dry-run`: neither should ask for anything.

## Using it

### Ask

Mention the bot with a request: `@nova-agents fix the flaky login test`. Each task gets its own thread in the shared `#tasks` channel; mention the bot there to follow up. To pick an agent, mention it by name (`@nova-claude …`) or start with its name (`codex: …`).

While an agent works, a card shows which agent and model it is, the directory, and what it's doing in plain words. Attach images, PDFs or other files and the agent gets them, saved in `.agentdock/uploads/` in the thread's directory (git ignores it). Agents can post files from their directory too (up to 10 MB, never hidden files or anything outside it).

### Choose the directory

Each thread works in one directory, a folder in your repos folder. Name it in your first message:

- `dir:web` works in `web`.
- `repo:owner/web` works in that machine's copy of the GitHub repo, and clones it if there's none.

Otherwise, unless you have only one, the bot asks in the thread. Reply with a number from its list, a directory's name, `none` for work that needs no repo, `new my-app`, or `clone owner/repo`. Say `switch directory` to move the thread later.

An agent from someone else's bot works where the others do when its machine has a directory of that name. Otherwise it asks too, and since each bot numbers its own list, answer with its @name first: `@amy-antigravity 3`.

### Work with several agents

Every agent you @mention joins the task, yours or anyone's: `@nova-codex work with @amy-antigravity on this`. The first one named leads:

1. It briefs each of the others with a distinct part.
2. Each helper does its part and reports back to the lead with what it pushed and how it checked it.
3. The lead merges the work and gives you one summary.

Other people's agents run on their own machines, so the work is shared through git: each helper pushes to its own branch. If a helper says nothing within 3 minutes of its brief (its bot may be offline), or finishes without reporting, the lead is told and carries on without it.

You can also mention one agent and ask it to bring in the others. To name an agent without bringing it in, leave off the @.

### Approvals and questions

Answer in the thread: `yes`, `no` or `always`, an option's number, or your own words.

### Words the bot handles itself

`stop`, `status`, `thanks`, `settings` and `switch directory`. `@nova-codex stop` stops just that agent.

## Settings

Say `@nova-agents settings` (or `@nova-codex settings` for one agent) and click the button to open your settings privately. `/agents settings` opens the same panel.

- **Who can use the bot:** just you, everyone, or roles and people you pick.
- **What agents may do:** Read only, Ask first (the default), Edits OK, or Full.
- **Each agent:** its model, which agent answers by default, and who may use it, if that differs from the bot (say, Antigravity open to everyone while Claude Code stays just you).
- **Plan usage.**

Other commands:

- `/agents disable agent:@nova-codex` turns one agent off and keeps its setup; `/agents enable` turns it back on.
- `/agents rename name:orbit` renames the agents to `@orbit-codex` and so on, and the bot to `orbit-agents` in each server (the username itself only changes in the developer portal).
- `start --max edits` caps the level on your machine, so nothing set in Discord can go beyond it.
- `/status`, `/stop`, `/help`, `/alerts`.

## GitHub alerts

`/alerts connect repo:<link> channel:#alerts` posts a repo's pull requests (opened, merged, reviews), issues (opened, closed) and new commits to a channel, using your `gh` login. Alerts are instant when the bot has **Manage Webhooks** and your login is an admin of the repo (`gh auth refresh -s admin:repo_hook`); otherwise the bot checks every couple of minutes while it runs, and says what's missing. `/alerts list` and `/alerts disconnect` manage them.

## Good to know

- **Agents run as you, on your machine.** Only let in people you'd trust in your repos. At the Full level an agent can run commands outside its directory.
- **One writer per directory.** On one machine, one agent at a time changes a directory; the next waits its turn.
- **Hand-offs are capped.** Agents pass work to each other for as long as a task needs, working for whoever started it and with their access. After 25 hand-offs in a row without a person posting, they pause for one.
- **Permissions:** the invite asks for Manage Roles (agents' @names), Manage Channels (`#tasks` and `#alerts`), Manage Webhooks (instant alerts) and Attach Files. A bot added earlier needs them granted to its role once.
- **Claude:** AgentDock adds Anthropic's Agent SDK to `~/.agentdock` the first time it's used (about 60 MB). Claude Code and Codex are otherwise used as you've installed them.
- **A second bot:** set `AGENTDOCK_HOME` to run another with its own settings.
- **Logs:** what happens (what started each turn, hand-offs, waits, approvals, timings; never what anyone wrote) goes to `~/.agentdock/logs/`, one JSON line per event. The terminal running the bot shows the same as it happens.

## Development

```sh
npm install
npm run check   # lint, typecheck and tests
```
