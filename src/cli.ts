import { aliasPrefix } from "./discord/aliases.js";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { PermissionFlagsBits, REST, Routes } from "discord.js";
import { findAgy } from "./agents/agy.js";
import { antigravitySignedIn, findAntigravity, signInToAntigravity } from "./agents/antigravity.js";
import { installAntigravity } from "./agents/antigravity-install.js";
import { ClaudeRunner } from "./agents/claude.js";
import { claudeSignIn, findClaude, installClaudeSdk, loadClaudeSdk } from "./agents/claudeSdk.js";
import { resolveCommand } from "./agents/locate.js";
import { LEVEL_NAMES, LEVELS, PROVIDER_NAMES, PROVIDERS, type Level, type Provider } from "./agents/types.js";
import type { Audience } from "./access.js";
import { Store } from "./store.js";
import { INSTALL_CLAUDE, runBot, type BotSettings } from "./bot.js";
import { Projects } from "./projects.js";
import { agentdock } from "./command.js";
import { installPiper } from "./voice/piper.js";
import { exportThread } from "./export.js";
import { findSpeech } from "./voice/speech.js";

const USAGE = `AgentDock: your own Discord bot for the Claude Code, Codex and Antigravity on this machine.

Run these as \`${agentdock("<command>")}\`:
  setup                    Set up your bot (paste its token here; it stays on this machine)
  start                    Run your bot
  invite                   Show the link that adds your bot to a server
  export <thread link>     Save a thread's messages and your bot's log for it to one file here,
                           to send to whoever's helping you look into it
  install antigravity      Download Google's Antigravity runtime (about 110 MB)
  install piper            Natural voices in about 50 languages for voice calls, run on this
                           machine (needs Python 3; about 150 MB, plus 60 MB per language used)
  login antigravity        Sign in to Antigravity with your Google account
                           (not needed with Google's agy CLI: it's used instead when installed)

Options for setup:
  --projects <dir>          Folder holding your repos; each folder in it is a directory agents can work in (default: here)
  --agents <list>           Any of claude, codex, antigravity, comma-separated (default: ask)
  --who <me|everyone|picked> Who can use your bot (default: ask; pick roles and people in /agents settings)
  --level <level>           What agents may do: read, ask, edits or full (default: ask)

Options for start:
  --projects <dir>          Change the folder agents work in
  --max <level>             Cap the level on this machine, so nothing in Discord can raise it
                            (read, ask, edits; full removes the cap)
  --codex-path <path>       The Codex CLI, if it isn't on your PATH
  --claude-path <path>      Claude Code's \`claude\`, if it isn't on your PATH
  --antigravity-path <dir>  Antigravity's runtime folder, if it isn't found on its own
  --agy-path <path>         Google's \`agy\` CLI, if it isn't on your PATH`;

/** AGENTDOCK_HOME lets a second bot, or a test, keep its own settings and state. */
const HOME = process.env.AGENTDOCK_HOME ?? join(homedir(), ".agentdock");
const SETTINGS_FILE = join(HOME, "bot.json");

/**
 * What the bot needs in a server: read and answer (files the agents post included), in threads it
 * starts, pinning a thread's shared note, plus Manage Roles for the @name role it gives each agent, Manage Channels to create the
 * shared #tasks and #alerts when a server has none, and Manage Webhooks for the webhook GitHub
 * posts instant alerts through. It only touches roles, channels and webhooks it made. Nothing else
 * administrative.
 */
export const BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.PinMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
].reduce((all, flag) => all | flag, 0n);

/** Discord's application flag for the Message Content intent on bots in under 100 servers. */
const MESSAGE_CONTENT_LIMITED = 1 << 19;

export function inviteLink(applicationId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot+applications.commands&permissions=${BOT_PERMISSIONS}`;
}

/** A bot token starts with its application's ID, base64-encoded. */
export function applicationIdFrom(token: string): string | undefined {
  try {
    const id = Buffer.from(token.split(".")[0] ?? "", "base64").toString("utf8");
    return /^\d{17,20}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      projects: { type: "string" },
      agents: { type: "string" },
      who: { type: "string" },
      level: { type: "string" },
      max: { type: "string" },
      "codex-path": { type: "string" },
      "claude-path": { type: "string" },
      "antigravity-path": { type: "string" },
      "agy-path": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, what] = positionals;
  if (values.help || !command) return console.log(USAGE);

  if (command === "install" && what === "piper") {
    await installPiper(HOME, (message) => console.log(message));
    return console.log("Installed. Restart your bot: voice calls use Piper from then on, in each line's own language.");
  }

  if (command === "install" || command === "login") {
    if (what !== "antigravity") return fail(command === "install" ? "Usage: agentdock install antigravity|piper" : "Usage: agentdock login antigravity");
    const agy = findAgy({ antigravityPath: values["antigravity-path"], agyPath: values["agy-path"] ?? load()?.agyPath });
    if (agy) return console.log(`Antigravity runs through the agy CLI here (${agy}), so there's nothing to ${command === "login" ? "sign in to" : "install"}. If it isn't signed in yet, run \`agy\` once in a terminal.`);
    if (command === "login") return login(values["antigravity-path"]);
    await installAntigravity((message) => console.log(message));
    return console.log(`Installed. Next, sign in: ${agentdock("login antigravity")}`);
  }

  if (command === "invite") {
    const saved = load();
    const id = saved && applicationIdFrom(saved.token);
    if (!id) return fail(`Set up your bot first: ${agentdock("setup")}`);
    return console.log(`Open this to add your bot to a server (you need Manage Server there, or send it to someone who has it):\n${inviteLink(id)}`);
  }

  if (command === "export") {
    const saved = load();
    if (!saved) return fail(`Set up your bot first: ${agentdock("setup")}`);
    if (!what) return fail(`Usage: ${agentdock("export <thread link>")} (in Discord, right-click the thread and pick Copy Link)`);
    const file = await exportThread(saved.token, HOME, what).catch((error: Error) => fail(error.message));
    return console.log(`Saved to ${file}\nIt has everything people wrote in the thread (secrets masked); read it before sending it on.`);
  }

  if (command === "start") {
    const saved = load();
    if (!saved) return fail(`Set up your bot first: ${agentdock("setup")}`);
    const max = values.max ? parseLevel(values.max, "--max") : saved.max;
    const projectsDir = values.projects ? resolve(values.projects) : saved.projectsDir;
    if (max !== saved.max || projectsDir !== saved.projectsDir) save({ ...saved, projectsDir, ...(max && max !== "full" ? { max } : { max: undefined }) });
    console.log(workingIn(projectsDir));
    if (max && max !== "full") console.log(`Capped on this machine at ${LEVEL_NAMES[max].label}: nothing set in Discord goes beyond that.`);
    return runBot({ ...saved, agyPath: values["agy-path"] ?? saved.agyPath, projectsDir, ...(max && max !== "full" ? { max } : { max: undefined }) }, HOME);
  }

  if (command === "setup") return setup(values);
  fail(`Unknown command "${command}".\n\n${USAGE}`);
}

async function setup(values: {
  projects?: string;
  agents?: string;
  who?: string;
  level?: string;
  "codex-path"?: string;
  "claude-path"?: string;
  "antigravity-path"?: string;
  "agy-path"?: string;
}) {
  const previous = load();
  console.log(
    [
      "This sets up your own Discord bot for the agents on this machine.",
      "",
      "1. Open https://discord.com/developers/applications and click New Application. The name is what people will @mention.",
      "2. Go to Bot, click Reset Token, and copy it.",
      "",
      "The token is saved only on this machine. Never paste it into Discord or share it.",
    ].join("\n"),
  );
  const token = (await askHidden(previous ? "Paste the bot token (Enter keeps the saved one): " : "Paste the bot token: ")) || previous?.token;
  if (!token) return fail("No token given.");
  const applicationId = applicationIdFrom(token);
  if (!applicationId) return fail("That doesn't look like a bot token. Copy it again from the Bot page (Reset Token).");

  const rest = new REST().setToken(token);
  let name: string;
  try {
    name = ((await rest.get(Routes.user())) as { username: string }).username;
  } catch {
    return fail("Discord didn't accept that token. Reset it on the Bot page and try again.");
  }
  // The bot reads replies to its questions and the thread it's asked about, which needs this
  // setting; Discord lets a bot turn it on for itself while it's in fewer than 100 servers.
  try {
    const application = (await rest.get(Routes.currentApplication())) as { flags?: number };
    if (!((application.flags ?? 0) & MESSAGE_CONTENT_LIMITED))
      await rest.patch(Routes.currentApplication(), { body: { flags: (application.flags ?? 0) | MESSAGE_CONTENT_LIMITED } });
  } catch {
    console.log("Couldn't turn on Message Content Intent automatically. On the Bot page, switch it on under Privileged Gateway Intents.");
  }

  const codexPath = values["codex-path"] ?? previous?.codexPath ?? "codex";
  const claudePath = values["claude-path"] ?? previous?.claudePath;
  const antigravityPath = values["antigravity-path"] ?? previous?.antigravityPath;
  const agyPath = values["agy-path"] ?? previous?.agyPath;
  const agy = findAgy({ agyPath, antigravityPath });
  const agents = await chooseAgents(values.agents, codexPath, claudePath, antigravityPath, agy);
  if (!agents.length) return fail(`No agents found. Install and sign in to Claude Code (\`claude\`), Codex (\`codex\`) or Antigravity (\`${agentdock("install antigravity")}\`) first.`);
  if (agents.includes("claude")) {
    const executable = findClaude(claudePath);
    if (!executable) return fail(`Claude Code isn't installed here${claudePath ? ` (looked for ${claudePath})` : ""}. ${INSTALL_CLAUDE.replace("start AgentDock", "run setup")}`);
    await installClaudeSdk(HOME, (message) => console.log(`\n${message}`)).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
    const runner = new ClaudeRunner(undefined, { load: () => loadClaudeSdk(HOME), executable: () => executable });
    if (!(await runner.signedIn().catch(() => true)))
      console.log(`\nClaude Code isn't signed in on this machine yet. To sign in, ${claudeSignIn(executable)}; your bot can use it right after.`);
  }
  if (agents.includes("antigravity") && agy) console.log(`\nAntigravity will run through the agy CLI (${agy}) and its own sign-in.`);
  else if (agents.includes("antigravity") && !antigravitySignedIn()) await login(antigravityPath);
  const speech = findSpeech(HOME);
  if ("missing" in speech) console.log(`\nFor voice (say \`join\` in a voice channel to hear when agents finish or need you), install ${speech.missing}.`);
  const projectsDir = await chooseProjects(values.projects, previous?.projectsDir);
  const audience = await chooseAudience(values.who);
  const level = await chooseLevel(values.level);
  save({ token, projectsDir, agents, codexPath, ...(claudePath ? { claudePath } : {}), ...(previous?.max ? { max: previous.max } : {}), ...(antigravityPath ? { antigravityPath } : {}), ...(agyPath ? { agyPath } : {}) });
  // Who and what level are the same settings /agents changes, so they live in the bot's state.
  const state = new Store(join(HOME, "state.sqlite"));
  state.setSetting("audience", audience);
  state.setSetting("level", level);
  // A name picked with /agents rename outlasts running setup again.
  const prefix = state.setting("aliasPrefix") ?? aliasPrefix(name);
  state.close();

  console.log(
    [
      "",
      `Your bot "${name}" is set up with ${agents.map((agent) => PROVIDER_NAMES[agent]).join(", ")}. ${workingIn(projectsDir)}`,
      `People mention it as @${name}, or each agent by name: ${agents.map((agent) => `@${prefix}-${agent}`).join(", ")}.`,
      "",
      "Add it to a server (you need Manage Server there, or send this link to someone who has it):",
      inviteLink(applicationId),
      "",
      `Then run it:  ${agentdock("start")}`,
      "Only you can use it at first. In Discord, /agents settings lets you pick the roles and people who can.",
    ].join("\n"),
  );
}

async function chooseAgents(flag: string | undefined, codexPath: string, claudePath: string | undefined, antigravityPath: string | undefined, agy: string | undefined): Promise<Provider[]> {
  if (flag) {
    const picked = flag.split(",").map((name) => name.trim());
    const unknown = picked.filter((name) => !(PROVIDERS as readonly string[]).includes(name));
    if (unknown.length) fail(`Unknown agent: ${unknown.join(", ")}. Use any of ${PROVIDERS.join(", ")}, comma-separated.`);
    return picked as Provider[];
  }
  const found: Provider[] = [];
  if (findClaude(claudePath)) found.push("claude");
  else if (existsSync(join(homedir(), ".claude"))) console.log(`\nClaude Code isn't installed here, so your bot can't use it yet. ${INSTALL_CLAUDE.replace("start AgentDock", "run setup")}`);
  if (resolveCommand(codexPath, "codex")) found.push("codex");
  if (agy || findAntigravity(antigravityPath)) found.push("antigravity");
  if (!process.stdin.isTTY || !found.length) return found;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const chosen: Provider[] = [];
  for (const provider of found) {
    const answer = await prompt.question(`Let your bot use ${PROVIDER_NAMES[provider]}? [Y/n] `);
    if (!/^n/i.test(answer.trim())) chosen.push(provider);
  }
  prompt.close();
  return chosen;
}

function workingIn(projectsDir: string): string {
  return new Projects(projectsDir).single ? `Agents work in ${projectsDir}.` : `Agents work in the folders inside ${projectsDir}.`;
}

/** Where people usually keep their repos. */
const USUAL_FOLDERS = ["code", "Code", "Projects", "projects", "Desktop/Projects", "Developer", "dev", "src", "repos", "git", "GitHub"];

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** How many git repos sit directly inside a folder. */
export function repoCount(folder: string): number {
  return new Projects(folder).list().filter((project) => existsSync(join(project.path, ".git"))).length;
}

/**
 * Folders setup offers as the projects folder: the current one, the one set up before, and the
 * usual places, when they hold repos, most repos first. The home folder is never offered: its
 * folders are Desktop and Documents, not repos.
 */
export function projectFolderChoices(home: string, cwd: string, previous: string | undefined): { folder: string; repos: number }[] {
  const seen = new Set<string>();
  const choices: { folder: string; repos: number }[] = [];
  for (const folder of [cwd, previous, ...USUAL_FOLDERS.map((name) => join(home, name))]) {
    if (!folder || seen.has(folder.toLowerCase()) || resolve(folder) === resolve(home) || !isFolder(folder)) continue;
    seen.add(folder.toLowerCase());
    const repos = new Projects(folder).single ? 1 : repoCount(folder);
    if (repos > 0 || folder === previous) choices.push({ folder, repos });
  }
  return choices.sort((a, b) => b.repos - a.repos);
}

/**
 * A folder someone typed: `~/code`, a path from the current folder, or a home-relative one
 * written as if absolute ("/Desktop/Projects" for ~/Desktop/Projects).
 */
export function resolveFolder(answer: string, home: string, cwd: string): string | undefined {
  const typed = answer.trim().replace(/^["']|["']$/g, "").replace(/^~(?=$|\/)/, home);
  if (!typed) return undefined;
  for (const candidate of [resolve(cwd, typed), join(home, typed)]) if (isFolder(candidate)) return candidate;
  return undefined;
}

function tilde(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

async function chooseProjects(flag: string | undefined, previous: string | undefined): Promise<string> {
  const home = homedir();
  const cwd = process.cwd();
  let folder: string | undefined;
  if (flag) {
    folder = resolveFolder(flag, home, cwd);
    if (!folder) return fail(`There's no folder at ${flag}.`);
  } else {
    const choices = projectFolderChoices(home, cwd, previous);
    folder = choices[0]?.folder ?? (previous && isFolder(previous) ? previous : cwd);
    if (process.stdin.isTTY) {
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      console.log("\nWhich folder holds your repos? Each folder inside it is a directory agents can work in.");
      choices.forEach(({ folder: choice, repos }, index) =>
        console.log(`  ${index + 1}. ${tilde(choice)} (${repos} repo${repos === 1 ? "" : "s"}${choice === previous ? ", set up before" : ""})`),
      );
      const ask = choices.length ? `Choose 1-${choices.length}, or type a folder [1]: ` : `Folder [${tilde(folder)}]: `;
      for (;;) {
        const answer = (await prompt.question(ask)).trim();
        const picked = /^\d+$/.test(answer) ? choices[Number(answer) - 1]?.folder : answer ? resolveFolder(answer, home, cwd) : folder;
        if (picked) {
          folder = picked;
          break;
        }
        console.log(/^\d+$/.test(answer) ? `Pick a number from 1 to ${choices.length}.` : `There's no folder at ${answer}. Try again, like ~/code or ${tilde(cwd)}.`);
      }
      prompt.close();
    }
  }
  if (new Projects(folder).single) {
    console.log(`${tilde(folder)} is a git repo, so agents work in it alone. To let them work across your repos, run setup again and pick the folder that holds them.`);
    return folder;
  }
  const found = new Projects(folder).list().map((project) => project.name);
  console.log(
    found.length
      ? `Agents can work in ${found.length} folder${found.length === 1 ? "" : "s"} in ${tilde(folder)}: ${found.slice(0, 8).join(", ")}${found.length > 8 ? ", …" : ""}`
      : `${tilde(folder)} has no folders inside yet; agents can create one when asked ("new directory my-app").`,
  );
  return folder;
}

function parseLevel(value: string, flag: string): Level {
  if ((LEVELS as readonly string[]).includes(value)) return value as Level;
  return fail(`Unknown ${flag} level "${value}". Use read, ask, edits or full.`);
}

async function choose<T extends string>(question: string, options: [T, string][], fallback: T): Promise<T> {
  if (!process.stdin.isTTY) return fallback;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`\n${question}`);
  options.forEach(([value, label], index) => console.log(`  ${index + 1}. ${label}${value === fallback ? " (default)" : ""}`));
  const answer = Number((await prompt.question(`Choose 1-${options.length}: `)).trim());
  prompt.close();
  return options[answer - 1]?.[0] ?? fallback;
}

/** The same choice as "Who can use it" in /agents. */
async function chooseAudience(flag: string | undefined): Promise<Audience> {
  if (flag === "me" || flag === "everyone" || flag === "picked") return flag;
  if (flag) return fail(`Unknown --who "${flag}". Use me, everyone or picked.`);
  return choose(
    "Who can use your bot? (Change it any time in /agents settings.)",
    [
      ["me", "Just me"],
      ["everyone", "Everyone in the server"],
      ["picked", "Roles and people I pick in /agents settings"],
    ],
    "me",
  );
}

/** The same choice as "What agents may do" in /agents. */
async function chooseLevel(flag: string | undefined): Promise<Level> {
  if (flag) return parseLevel(flag, "--level");
  return choose(
    "What may your agents do, for everyone who can use them? (Change it any time in /agents settings.)",
    LEVELS.map((level) => [level, `${LEVEL_NAMES[level].label}: ${LEVEL_NAMES[level].description}`]),
    "ask",
  );
}

/** Reads a line without showing it, so the token doesn't end up on screen or in scrollback. */
async function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const lines = createInterface({ input: process.stdin });
    for await (const line of lines) return line.trim();
    return "";
  }
  process.stdout.write(question);
  return new Promise((done) => {
    let value = "";
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return done(value.trim());
        }
        if (char === "\u0003") process.exit(130);
        if (char === "\u007f") value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on("data", onData);
  });
}

/** Opens Google sign-in in the browser and waits until it's done. */
async function login(antigravityPath: string | undefined) {
  const runtime = findAntigravity(antigravityPath);
  if (!runtime) return fail(`Antigravity isn't installed here. Run \`${agentdock("install antigravity")}\` first.`);
  console.log("Signing in to Antigravity with your Google account. Finish in the browser window that opens…");
  await signInToAntigravity(runtime, (url) => console.log(`If no browser opened, open this link on this computer:\n${url}`));
  console.log("Signed in to Antigravity.");
}

function load(): BotSettings | undefined {
  try {
    return JSON.parse(readFileSync(SETTINGS_FILE, "utf8")) as BotSettings;
  } catch {
    return undefined;
  }
}

/** The token is the bot's whole identity, so only this user may read the file. */
function save(settings: BotSettings) {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// Importing this file for its helpers (as tests do) must not run the command line.
if (process.argv[1] && /(agentdock(\.mjs)?|cli\.ts)$/.test(process.argv[1])) await main();
