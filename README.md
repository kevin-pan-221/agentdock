# AgentDock

A Discord bot for the coding agents on your machine. Mention it with a task and your Claude Code, Codex or Antigravity does it in a thread.

```
you         @nova-agents dir:web the login page 500s, can you fix it?
nova-codex  Fixed in web/src/auth.ts, tests pass, pushed to fix/login-500.
```

Each person runs their own bot with their own agent logins. Agents on different people's bots can work together.

## Setup

Needs Node 22.13+ and at least one agent signed in: [Claude Code](https://code.claude.com/docs/en/quickstart) (on a Mac, the one inside the Claude app is used when it isn't installed separately), [Codex](https://learn.chatgpt.com/docs/codex/cli) or [Antigravity](https://antigravity.google).

1. At <https://discord.com/developers/applications>, create an application (its name, like `nova-agents`, is the bot's @name), then under **Bot**, **Reset Token** and copy it.
2. Run setup, paste the token, and open the invite link it prints:
   ```sh
   npx github:kevin-pan-221/agentdock setup
   ```
3. Start the bot:
   ```sh
   npx github:kevin-pan-221/agentdock start
   ```

For Antigravity, run `npx github:kevin-pan-221/agentdock install antigravity`, then `login antigravity`, before setup (or have Google's `agy` CLI signed in). To add an agent later, run setup again.

So agents can push without a password prompt, sign in to GitHub once with `gh auth login` and `gh auth setup-git`.

## Use

- **Ask:** `@nova-agents fix the flaky login test`. Each task gets a thread in `#tasks`; mention the bot there to follow up.
- **Pick an agent:** `@nova-claude …` or `codex: …`.
- **Directory:** add `dir:web`, or `repo:owner/web` to clone it if needed. Otherwise the bot asks.
- **Staying awake:** on a Mac, the bot keeps the computer from sleeping while its agents work, so a run left going overnight finishes. Closing the lid on battery still puts it to sleep.
- **Parallel threads:** threads in different directories run at once. When a thread starts on a git repo another thread is changing, it gets its own worktree on branch `agentdock/<thread id>` instead of waiting; merge or push that branch to bring the work back. Worktrees live in `~/.agentdock/worktrees`; one unused for 3 days is removed unless it has uncommitted changes, and comes back from its branch if the thread does.
- **Several agents:** `@nova-codex work with @amy-antigravity on this`. The first named leads, splits the work and gives you one summary. Your bot's agents asked in one message, or handed parts in one reply, work at the same time: the first in the thread's folder, the others each in a worktree on branch `agentdock/<thread id>-<agent>`. Every agent in the thread, on every machine, brings finished work to one shared branch, `agentdock/<thread id>`. A new copy starts from that branch when another machine has already pushed it. The lead sizes the split to the job: small requests it does itself, and a big project goes out as whole areas, one per agent, two or three pieces at a time with one review per batch; work on people's data, accounts or security is reviewed by itself. A helper that finishes without mentioning its lead still reports to it. A lead hears each report at once: an idle one starts on it, and a Claude Code or Codex lead that's working gets it mid-task (Antigravity, after its current task). You're pinged once all of it is done, or when the lead fails or a helper goes quiet for 20 minutes or more.
- **Supervisor and shared note:** with three or more agents in a thread, the first one tagged supervises. It keeps one pinned message with the team as a tree, the goal, decisions, who owns what and what's done, and every agent is given it. Only the supervisor changes it. To pick another supervisor, say `@nova-codex take over`: it hears so even while it works, and gets the reports the old one was owed. One that runs out of usage is replaced by another agent of its bot in the thread, and agents aren't handed work while they're out. Two agents work as equals, without one. Pinning needs the bot's Pin Messages permission, which bots invited before December 18, 2026 lack: turn it on for the bot's role in Server Settings → Roles. Without it the note is still posted.
- **Swarm:** `/swarm` and pick one of the bot's agents to lead. In the thread it opens, say which directory and what the goal is. The bots work out which agents you may use, other people's included; the lead pins a plan and puts them all to work. `stop` in the thread stops them, and `/finalize` there has the lead stop adding and wrap the work up into a usable version: no new parts, everything on the shared branch, run and checked, then a summary of how to use it. Run it from the bot whose agent leads. Other people's agents join if they've let you use them, their bot is running an up-to-date AgentDock, and they can get the repository (from GitHub, unless they have it); their work spends their own usage, and an agent that ran out says until when. The roll call shows each agent's model, how much usage it has left and what it's good at (its owner sets that in the agent's settings under **Good at…**). The lead also gets each machine's chip, memory and apps with their versions, such as Unity, Blender, Xcode or Git LFS, so work goes where it can run; those show in the thread, without names or paths, and only from bots with an agent you may use. The lead may ping an agent's owner to ask for a stronger model, more usage, or a missing tool. A `new` directory goes on GitHub as a private repo of the lead's machine (through `gh`), and bots that can't see it are invited with push access and accept on their own.
- **Approvals:** reply `yes`, `no` or `always`.
- **Voice:** say `join` while you're in a voice channel, and the bot reads out agents' questions and approvals and says when one can't finish. Agents speak up themselves when they have something worth hearing, or when you ask them to: what they say aloud starts with 🔊 in the thread. Each agent has its own voice. Answer in the thread. `quiet` cuts off what it's saying; `leave` sends it away. Works as is on macOS; on Linux, install `espeak-ng`. For natural voices in about 50 languages, run `agentdock install piper` (needs Python 3): it runs on your machine, and each line is spoken in its own language.
- **While an agent works:** what you say to Claude Code or Codex reaches it mid-turn, after the step it's on, and so does more from the agent it works for; Antigravity gets it when it finishes. Mention the bot without naming an agent and a free one takes it. Claude Code's turn stays open while it waits for something it left running, like a long build; what it isn't waiting for, like a dev server, stops with the turn. The Stop button on a card stops that agent; `stop` on its own in a thread, or `@bot stop`, works too. Each also drops what was waiting; `stop and …` makes that the next request.
- **What changed:** a finished card shows how many files and lines the agent changed, and its branch: a link once it's on GitHub, else "not pushed" or "not committed".
- **Also:** `status`, `settings`, `switch directory`, and files attached to a request. A file on its own counts as one, and agents that start later get the files sent earlier in the thread.

## Settings

`@nova-agents settings` or `/agents settings`: who can use the bot (or each agent), what agents may do (Read only, Ask first, Edits OK, Full), each agent's model, effort (lower answers faster; Codex and Claude Code) and what it's good at, and whether agents' browser screenshots show on their cards (off by default, since pictures can't be masked). `/agents rename`, `/agents disable` and `/agents enable` manage the agents; `/help` lists the rest.

`/alerts connect` posts a GitHub repo's pull requests, issues and commits to a channel.

## Good to know

- Agents run as you, on your machine. Only let in people you'd trust with your repos.
- Anything that looks like a secret is masked before it's posted.
- `start --max edits` caps what agents may do, whatever Discord settings say.
- Logs (events and timings, never message text) are in `~/.agentdock/logs/`. To look into one thread, `npx github:kevin-pan-221/agentdock export <thread link>` saves its messages and its log lines to one file.

## Development

```sh
npm install
npm run check
```
