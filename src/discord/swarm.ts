import type { AnyThreadChannel, Guild, GuildMember, Message, TextChannel } from "discord.js";
import type { Access, Member } from "../access.js";
import { NO_DIRECTORY, takeDirectory } from "../directories.js";
import { parseIntent } from "../intents.js";
import { outOfUsage } from "../outOfUsage.js";
import { formatDuration, type Router } from "../router.js";
import type { Agent, Store } from "../store.js";
import { aliasBot, isAliasName, type Aliases } from "./aliases.js";
import { filesOnly, readableRequest, threadTitle } from "./mentions.js";

/**
 * `/swarm`: a thread where one agent leads every agent its person may use, on this bot and other
 * people's. The bots settle it in the thread itself, with these three messages. Other bots read
 * them, perhaps running another version, so keep how each one starts.
 */
const GOAL = (userId: string) => `🎯 <@${userId}> **What's the swarm's goal?** Every agent here you can use, other people's included, will work on your answer.`;
const ROLL = "📣 **Roll call**";
const HERE = "🙋 **Here**";
const LINE = /^(✅|❌) @([\w.-]+)(?: · (.+))?$/;
/** Under a bot's answer: what its machine has, so the lead gives work to one that can do it. */
const MACHINE = /^-# machine: (.+)$/m;
/** Under a bot's answer: who owns its agents, whom the lead may ask for what only they can do. */
const OWNER = /^-# owner:<@(\d+)>$/m;
/** Under a bot's answer when it can't see the repository: who to invite. */
const LOGIN = /^-# github:([A-Za-z\d-]{1,39})$/m;
const NO_ACCESS = "no access to the repo";
/** Under the same answer while its bot waits for that invitation: it corrects the answer once it's in. */
const CHECKING = "-# Checking again for a minute, in case it gets invited.";

/** What a swarm does on GitHub, with this machine's login. */
export interface GitHub {
  /** A directory's repository, "owner/name", when it has one. */
  repo(project: string): Promise<string | undefined>;
  /** Puts a directory made for a thread on GitHub; undefined for any other directory. */
  publish(project: string): Promise<{ repo: string } | string | undefined>;
  login(): Promise<string | undefined>;
  invite(repo: string, login: string): Promise<boolean>;
}

/** An agent's answer to a roll call; `why` it's out, or what limits it. */
interface Answer {
  name: string;
  in: boolean;
  why?: string;
}

/** A swarm being set up by this bot, kept in the store as `swarm:<thread>` until its lead starts. */
interface Setup {
  lead: string;
  by: string;
  /** The goal has been asked for. */
  asked?: boolean;
}

const NO_PINGS = { parse: [] as [] };
const shown = ({ name, in: isIn, why }: Answer) => `${isIn ? "✅" : "❌"} @${name}${why ? ` · ${why}` : ""}`;

/** Something the person said while the bots answered the roll call, as the lead reads it. */
interface Said {
  message: Message;
  text: string;
}

export class Swarms {
  /** Roll calls under way: who has answered, what else the person said meanwhile, and how to end the wait. */
  private readonly calling = new Map<string, { answers: Map<string, Answer[]>; logins: Map<string, string>; checking: Set<string>; owners: Map<string, string>; machines: Map<string, string>; more: Said[]; heard(): void }>();

  constructor(
    private readonly store: Store,
    private readonly router: Pick<Router, "answerDirectory" | "askDirectory" | "dropQuestion" | "handle" | "joinDirectory" | "machine" | "profile" | "supervise" | "threadDirectory">,
    private readonly aliases: Pick<Aliases, "role">,
    private readonly access: Pick<Access, "canUse" | "level">,
    /** This bot's user ID. */
    private readonly me: () => string,
    private readonly github: GitHub,
    /** How long to wait for other bots; how long one may spend copying the repository first (shorter); how long it looks for an invitation to it, and how often. */
    private readonly waits = { answersMs: 15_000, copyMs: 10_000, inviteMs: 60_000, retryMs: 2_000 },
  ) {}

  /** Opens a swarm's thread in `channel` with whoever asked in it, and asks where the work goes. */
  async open(channel: Pick<TextChannel, "send">, agent: Agent, userId: string, guild: Guild): Promise<AnyThreadChannel> {
    const note = await channel.send({ content: `**Swarm** led by **@${this.nameOf(guild, agent)}**, started by <@${userId}>`, allowedMentions: NO_PINGS });
    const thread = await note.startThread({ name: "New swarm" });
    await thread.members.add(userId).catch(() => {});
    this.store.createThread({ threadId: thread.id, ownerId: userId });
    this.save(thread.id, { lead: agent.id, by: userId });
    await this.router.askDirectory(thread, agent, userId);
    await this.askGoal(thread);
    return thread;
  }

  /** A person's message in a thread whose swarm is being set up. True when it was part of that. */
  async answer(message: Message): Promise<boolean> {
    const thread = message.channel;
    if (!thread.isThread()) return false;
    const setup = this.setup(thread.id);
    if (!setup || message.author.id !== setup.by) return false;
    const agent = this.store.agent(setup.lead);
    const role = agent && this.aliases.role(thread.guildId, agent.id);
    const text = readableRequest(message.content, new Set([`<@${this.me()}>`, ...(role ? [`<@&${role.id}>`] : [])]), (token) => {
      const id = /\d+/.exec(token)![0];
      const name = token.startsWith("<@&") ? message.mentions.roles.get(id)?.name : message.mentions.users.get(id)?.username;
      return name && `@${name}`;
    });
    if (!agent || parseIntent(text)?.kind === "stop") {
      this.store.deleteSetting(`swarm:${thread.id}`);
      this.router.dropQuestion(thread.id);
      this.calling.get(thread.id)?.heard();
      await message.reply({ content: agent ? "Swarm called off." : "The agent leading this swarm is gone, so it's called off.", allowedMentions: NO_PINGS }).catch(() => {});
      return true;
    }
    const call = this.calling.get(thread.id);
    if (!this.router.threadDirectory(thread.id)) {
      // Not waiting for an answer any more: the bot restarted since it asked.
      if (!(await this.router.answerDirectory(message, text))) await this.router.askDirectory(thread, agent, setup.by);
      await this.askGoal(thread);
    } else if (!setup.asked) await this.askGoal(thread);
    else if (!text && !filesOnly(message)) return false;
    else if (call) {
      call.more.push({ message, text: text || filesOnly(message) });
      await message.react("✅").catch(() => {});
    } else await this.start(message, thread, agent, text);
    return true;
  }

  /** Another bot's message: answers its roll call, or takes its answer to this bot's. True when it was either. */
  async hear(message: Message): Promise<boolean> {
    const thread = message.channel;
    if (!thread.isThread()) return false;
    if (message.content.startsWith(ROLL)) {
      await this.answerRoll(message, thread);
      return true;
    }
    if (!message.content.startsWith(HERE)) return false;
    const call = this.calling.get(thread.id);
    // Each bot speaks only for its own agents.
    const theirs = new Set(this.others(thread.guild).get(message.author.id));
    const answers = message.content.split("\n").flatMap((line) => {
      const [, mark, name, why] = LINE.exec(line) ?? [];
      return name && theirs.has(name) ? [{ name, in: mark === "✅", ...(why ? { why: why.slice(0, 250) } : {}) }] : [];
    });
    if (answers.length) call?.answers.set(message.author.id, answers);
    const login = LOGIN.exec(message.content)?.[1];
    if (login) call?.logins.set(message.author.id, login);
    if (message.content.includes(CHECKING)) call?.checking.add(message.author.id);
    else call?.checking.delete(message.author.id);
    const owner = OWNER.exec(message.content)?.[1];
    if (owner) call?.owners.set(message.author.id, owner);
    const machine = MACHINE.exec(message.content)?.[1];
    if (machine) call?.machines.set(message.author.id, machine.slice(0, 300));
    call?.heard();
    return true;
  }

  /** Another bot's message was edited: it may be its answer to a roll call, corrected. */
  async hearEdit(message: Message): Promise<void> {
    if (message.content.startsWith(HERE)) await this.hear(message);
  }

  /** Who a swarm in this thread works for, once this bot has checked the goal is theirs; undefined in other threads. */
  async goal(thread: Message["channel"]): Promise<Message | undefined> {
    const id = thread.isThread() && this.store.setting(`goal:${thread.id}`);
    return id ? thread.messages.fetch(id).catch(() => undefined) : undefined;
  }

  private async askGoal(thread: AnyThreadChannel): Promise<void> {
    const setup = this.setup(thread.id);
    if (!setup || !this.router.threadDirectory(thread.id)) return;
    await thread.send({
      content: `${GOAL(setup.by)}\n-# Say it in your own words; no need to tag anyone. \`stop\` calls the swarm off.`,
      allowedMentions: { parse: [], users: [setup.by] },
    });
    this.save(thread.id, { ...setup, asked: true });
  }

  /** The goal is in: finds out who can work on it, then starts the lead with the team. */
  private async start(message: Message, thread: AnyThreadChannel, lead: Agent, goal: string): Promise<void> {
    void thread.setName(threadTitle(goal || [...message.attachments.values()].map((file) => file.name).join(", "), "Swarm")).catch(() => {});
    this.store.setSetting(`goal:${thread.id}`, message.id);
    const more: Said[] = [];
    const roll = await this.rollCall(message, thread, lead, more);
    // Called off while the bots answered.
    if (!roll) return;
    const { answers, machines } = roll;
    this.store.deleteSetting(`swarm:${thread.id}`);
    const helpers = answers.filter((answer) => answer.in);
    const name = this.nameOf(thread.guild, lead);
    const team = [name, ...helpers.map((helper) => helper.name)];
    // The lead also answers here when nobody is named.
    this.store.setSetting(`agent:${thread.id}`, lead.id);
    this.store.setSetting(`team:${thread.id}`, JSON.stringify(team));
    // Kept for an agent of this bot that takes over from the lead.
    if (helpers.length) this.store.setSetting(`roll:${thread.id}`, [`the agents were ${[roll.lead, ...helpers].map(named).join(", ")}.`, ...machineNote(machines)].join(" "));
    if (helpers.length) await this.router.supervise(thread, lead, team);
    const requester = { id: message.author.id, member: message.member, also: more.map((said) => said.message) };
    const owners = await Promise.all(
      (JSON.parse(this.store.setting(`owners:${thread.id}`) ?? "[]") as string[]).map(async (id) => (await thread.guild.members.fetch(id).catch(() => null))?.displayName ?? `<@${id}>`),
    );
    await this.router.handle(message, lead, `${[goal || filesOnly(message), ...more.map((said) => said.text)].join("\n")}\n\n${leadNote(helpers, answers.filter((answer) => !answer.in), owners, { why: roll.lead.why, machines })}`, requester, async () => thread);
  }

  /** Asks every bot here which of its agents are in; undefined when the swarm was called off meanwhile. */
  private async rollCall(message: Message, thread: AnyThreadChannel, lead: Agent, more: Said[]): Promise<{ lead: Answer; answers: Answer[]; machines: string[] } | undefined> {
    const name = this.nameOf(thread.guild, lead);
    const others = this.others(thread.guild);
    const answers = new Map<string, Answer[]>();
    const logins = new Map<string, string>();
    const checking = new Set<string>();
    const owners = new Map<string, string>();
    const machines = new Map<string, string>();
    // Asked now, so it's known by the time the other bots have answered.
    const here = this.store.agents().map((agent) => this.ownAnswer(agent, thread.guild, message.author.id, message.member));
    const known = Promise.all([this.profiled(here), this.router.machine()]);
    /** Bots invited to the repository, and whether that worked. */
    const invites = new Map<string, Promise<boolean>>();
    let made: string | undefined;
    let over!: () => void;
    const done = new Promise<void>((resolve) => (over = resolve));
    const heard = () => {
      if (!this.setup(thread.id)) return over();
      // At once, so the bot can say it's in after all. Only into a repo this swarm made: someone's
      // existing code isn't shared with others by itself.
      if (made)
        for (const [bot, login] of logins) {
          if (invites.has(bot)) continue;
          const invite = this.github.invite(made, login).catch(() => false);
          invites.set(bot, invite);
          void invite.then((worked) => {
            if (!worked) checking.delete(bot);
            heard();
          });
        }
      if ([...others.keys()].every((bot) => answers.has(bot) && !(made && checking.has(bot)))) over();
    };
    // Set before anything is waited for, so neither a second message nor a quick answer is missed.
    this.calling.set(thread.id, { answers, logins, checking, owners, machines, more, heard });
    let timer: NodeJS.Timeout | undefined;
    let asking: Message;
    try {
      const project = this.router.threadDirectory(thread.id)!;
      let repo = project === NO_DIRECTORY ? undefined : await this.github.repo(project).catch(() => undefined);
      // A directory made for this thread is only on this machine; other bots get it from GitHub.
      if (!repo && project !== NO_DIRECTORY && others.size) {
        const published = await this.github.publish(project).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
        if (typeof published === "object") repo = made = published.repo;
        const said = typeof published === "object" ? `Made a private GitHub repo, \`${published.repo}\`, so other machines can get it.` : published;
        if (said) await thread.send({ content: `-# ${said}`, allowedMentions: NO_PINGS }).catch(() => {});
      }
      const where = project === NO_DIRECTORY ? "dir:none" : repo ? `repo:${repo}` : `dir:${project}`;
      asking = await thread.send({
        content: `${ROLL} · who can work on this with @${name}?\n-# ${where}`,
        reply: { messageReference: message.id, failIfNotExists: false },
        allowedMentions: { ...NO_PINGS, repliedUser: false },
      });
      timer = setTimeout(over, this.waits.answersMs);
      heard();
      await done;
    } finally {
      clearTimeout(timer);
      this.calling.delete(thread.id);
    }
    const off = !this.setup(thread.id);
    const [mine, machine] = await known;
    const own = mine.filter((answer) => answer.name !== name);
    const leads = mine.find((answer) => answer.name === name)!;
    const invited = new Set<string>();
    for (const [bot, invite] of invites) if (await invite) invited.add(bot);
    const theirs = (bot: string, names: string[]) =>
      (answers.get(bot) ?? names.map((other) => ({ name: other, in: false, why: "no answer" }))).map((answer) =>
        invited.has(bot) && answer.why === NO_ACCESS ? { name: answer.name, in: true, why: "invited to the repo" } : answer,
      );
    const all = [...own, ...[...others].flatMap(([bot, names]) => theirs(bot, names))];
    const asked = [...owners].filter(([bot]) => answers.get(bot)?.some((answer) => answer.in) || invited.has(bot)).map(([, owner]) => owner);
    this.store.setSetting(`owners:${thread.id}`, JSON.stringify([...new Set(asked)]));
    // The question becomes its result, so the thread keeps one message.
    const result = off ? "The swarm was called off." : [`✅ @${name} · leads${leads.why ? ` · ${leads.why}` : ""}`, ...all.map(shown)].join("\n").slice(0, 1900);
    await asking.edit({ content: `📣 **Who's in**\n${result}`, allowedMentions: NO_PINGS }).catch(() => {});
    if (off) return undefined;
    const team = (names: Answer[]) => names.filter((answer) => answer.in || answer === leads).map((answer) => `@${answer.name}`).join(", ");
    const listed = [...others.keys()].map((bot) => [team(theirs(bot, [])), machines.get(bot)] as const).filter(([names]) => names);
    return { lead: leads, answers: all, machines: [[team(mine), machine] as const, ...listed].flatMap(([names, has]) => (has ? [`${names}: ${has}`] : [])) };
  }

  /** Says which of this bot's agents are in, for the person whose goal it is, and readies the directory. */
  private async answerRoll(message: Message, thread: AnyThreadChannel): Promise<void> {
    const goal = await this.checkedGoal(message, thread);
    if (!goal) return;
    const userId = goal.author.id;
    const member: GuildMember | null = await thread.guild.members.fetch(userId).catch(() => null);
    let answers = this.store.agents().map((agent) => this.ownAnswer(agent, thread.guild, userId, member));
    let login: string | undefined;
    let able = answers;
    const known = Promise.all([this.profiled(answers), answers.some((answer) => answer.in) ? this.router.machine() : undefined]);
    const first = this.store.agents().find((_, index) => answers[index]!.in);
    if (first) {
      const spec = takeDirectory(message.content).directory ?? "";
      // A directory that isn't on GitHub is only on the lead's machine; one here by the same name is another.
      const local = /^-# dir:(?!none$)/m.test(message.content);
      let timer: NodeJS.Timeout | undefined;
      const copying = new Promise<"copying">((resolve) => (timer = setTimeout(() => resolve("copying"), this.waits.copyMs)));
      const joined = local ? undefined : await Promise.race([this.router.joinDirectory(thread, first, message.content, userId, async () => {}), copying]);
      clearTimeout(timer);
      const repo = /\brepo:(\S+)/.test(message.content);
      const why = local
        ? `\`${spec}\` is only on the lead's machine, not on GitHub`
        : joined === "copying"
          ? `still copying \`${spec}\``
          : this.router.threadDirectory(thread.id)
            ? undefined
            : repo
              ? NO_ACCESS
              : `can't get \`${spec}\` on its machine`;
      answers = await known.then(([profiled]) => profiled);
      able = answers;
      if (why) answers = answers.map((answer) => (answer.in ? { ...answer, in: false, why } : answer));
      // Shared only when it can't see the repo, so the lead can invite it.
      login = why === NO_ACCESS ? await this.github.login().catch(() => undefined) : undefined;
      // Work handed over here from now on is this person's.
      this.store.createThread({ threadId: thread.id, ownerId: userId });
      this.store.setSetting(`goal:${thread.id}`, goal.id);
    }
    const owner = this.store.agents()[0]?.ownerId;
    const machine = (await known)[1];
    if (!answers.length) return;
    const answer = (...more: string[]) => ({ content: [HERE, ...answers.map(shown), ...more, ...(machine ? [`-# machine: ${machine}`] : []), ...(owner ? [`-# owner:<@${owner}>`] : [])].join("\n"), allowedMentions: NO_PINGS });
    const sent = await thread.send(answer(...(login ? [`-# github:${login}`, CHECKING] : []))).catch(() => undefined);
    if (!login || !first || !sent) return;
    // The invitation comes only after this answer, so left alone it would go on saying there's no access.
    const until = Date.now() + this.waits.inviteMs;
    while (!this.router.threadDirectory(thread.id) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, this.waits.retryMs));
      await this.router.joinDirectory(thread, first, message.content, userId, async () => {}).catch(() => {});
    }
    if (this.router.threadDirectory(thread.id)) answers = able;
    await sent.edit(answer()).catch(() => {});
  }

  /**
   * The goal a roll call replies to, if its person really gave it to a swarm: the bot calling had
   * asked them for it by name, and it's the next thing they said. Otherwise any bot could pass off
   * something a person once said as a request, and use agents that are open to them.
   */
  private async checkedGoal(roll: Message, thread: AnyThreadChannel): Promise<Message | undefined> {
    const id = roll.reference?.messageId;
    const goal = id ? await thread.messages.fetch(id).catch(() => undefined) : undefined;
    if (!goal || goal.author.bot) return undefined;
    const earlier = await thread.messages.fetch({ limit: 50, before: goal.id }).catch(() => undefined);
    const last = [...(earlier?.values() ?? [])]
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1))
      .find((other) => other.author.id === goal.author.id || other.content.split("\n")[0] === GOAL(goal.author.id));
    return last?.author.id === roll.author.id && !last.editedTimestamp ? goal : undefined;
  }

  private ownAnswer(agent: Agent, guild: Guild, userId: string, member: Member): Answer {
    const name = this.nameOf(guild, agent);
    if (!this.access.canUse(userId, member, agent.id)) return { name, in: false, why: "not open to you" };
    if (this.store.agentOff(agent.id)) return { name, in: false, why: "turned off" };
    const out = outOfUsage(this.store, agent.id);
    if (out) return { name, in: false, why: `out of usage for ${formatDuration(out)}` };
    return { name, in: true, ...(this.access.level === "read" ? { why: "read only" } : {}) };
  }

  /** This bot's answers with each agent's model, usage left and strengths, so the lead gives each part to one that fits. */
  private profiled(answers: Answer[]): Promise<Answer[]> {
    const agents = this.store.agents();
    return Promise.all(
      answers.map(async (answer, index) => {
        if (!answer.in) return answer;
        const why = [answer.why, ...(await this.router.profile(agents[index]!))].filter(Boolean).join(" · ");
        return why ? { ...answer, why } : answer;
      }),
    );
  }

  /** The @names of other bots' agents in a server, by bot. */
  private others(guild: Guild): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const role of guild.roles.cache.values()) {
      const bot = isAliasName(role.name) ? aliasBot(guild, role) : undefined;
      if (bot && bot !== this.me()) found.set(bot, [...(found.get(bot) ?? []), role.name]);
    }
    return found;
  }

  private nameOf(guild: Guild, agent: Agent): string {
    return this.aliases.role(guild.id, agent.id)?.name ?? agent.name;
  }

  private setup(threadId: string): Setup | undefined {
    const saved = this.store.setting(`swarm:${threadId}`);
    return saved ? (JSON.parse(saved) as Setup) : undefined;
  }

  private save(threadId: string, setup: Setup) {
    this.store.setSetting(`swarm:${threadId}`, JSON.stringify(setup));
  }
}

const named = ({ name, why }: Answer) => `@${name}${why ? ` (${why})` : ""}`;

/** What a lead is told about the machines its agents work on. */
function machineNote(machines: string[]): string[] {
  if (!machines.length) return [];
  return [
    `Their machines: ${machines.map((line) => `${line}.`).join(" ")}`,
    "Agents on one machine share it. An app that's listed may still need a licence, and one that isn't may be somewhere unusual, so have an agent there check before you count on either. Use versions that every machine working with them has, give builds, renders and play tests to a machine with the app and the power for them, and run one heavy job at a time on each.",
  ];
}

/** What the lead is told beside the goal. `own`: what's known of the lead itself, and each machine's line. */
export function leadNote(helpers: Answer[], out: Answer[], owners: string[] = [], own: { why?: string; machines?: string[] } = {}): string {
  const missing = out.length ? ` Not available: ${out.map(({ name, why }) => `${name} (${why})`).join(", ")}.` : "";
  if (!helpers.length) return `(AgentDock: this was started as a swarm, but no other agent is available, so it's yours alone.${missing})`;
  return [
    `(AgentDock: this is a swarm and you lead it. In and waiting for you: ${helpers.map(named).join(", ")}.${own.why ? ` You: ${own.why}.` : ""}${missing}`,
    ...machineNote(own.machines ?? []),
    "First write the plan into the shared note, between [note] and [/note]: the goal, the shared decisions, and which agent owns which part.",
    "Then, in the same reply, start the agents: mention each by name with its part (what to do, why, what's known, what to send back), so that parts don't overlap or wait on each other. Split the main part of the goal first, not extras around it, and give each agent its first two or three pieces, to report on once.",
    "Use them all if the goal splits that far; if it doesn't, use fewer and say why in a line, writing the names of those you leave out without the @. Fit each part to its agent, by what the list says: the hardest to the strongest model, 3D and visual work to one that's good at it, checking what it looks like to one that can see screenshots, and long or urgent parts to those with plenty of usage left.",
    ...(owners.length
      ? [
          `Other people's agents here belong to ${owners.join(", ")}. Only an owner can switch their agent to a stronger model, top up its usage, or install what it lacks: when that would make a real difference, mention them once, in a line, and carry on meanwhile. If a person here said not to ask them, don't.`,
        ]
      : []),
    "Keep your own share small so you stay free to lead. You own the result: everyone's work lands on the thread's shared branch. Count a part done once its report names a commit there and a passing check, and, for anything people see or play, a screenshot or clip you've opened and looked at. Hand a part that failed to someone else, and finish with one summary for the person.)",
  ].join(" ");
}
