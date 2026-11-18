import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { PermissionFlagsBits, REST, Routes } from "discord.js";
import { antigravitySignedIn, findAntigravity, signInToAntigravity } from "./agents/antigravity.js";
import { installAntigravity } from "./agents/antigravity-install.js";
import { ClaudeRunner } from "./agents/claude.js";
import { CEILING_NAMES, CEILINGS, PROVIDER_NAMES, PROVIDERS, type Ceiling, type Provider } from "./agents/types.js";
import { runBot, type BotSettings } from "./bot.js";
import { Projects } from "./projects.js";

const USAGE = `AgentDock: your own Discord bot for the Claude Code, Codex and Antigravity on this machine.

  agentdock setup                    Set up your bot (paste its token here; it stays on this machine)
  agentdock start                    Run your bot
  agentdock invite                   Show the link that adds your bot to a server
  agentdock install antigravity      Download Google's Antigravity runtime (about 110 MB)
  agentdock login antigravity        Sign in to Antigravity with your Google account

Options for setup:
  --projects <dir>          Folder holding your repos; each folder in it is a directory agents can work in (default: here)
  --agents <list>           Any of claude, codex, antigravity, comma-separated (default: ask)
  --allow <level>           The most agents may do on this machine: read, edits, or full (default: ask)
                            (start also takes --projects and --allow, to change them)
  --codex-path <path>       The Codex CLI, if it isn't on your PATH
  --antigravity-path <dir>  Antigravity's runtime folder, if it isn't found on its own`;

/** AGENTDOCK_HOME lets a second bot, or a test, keep its own settings and state. */
const HOME = process.env.AGENTDOCK_HOME ?? join(homedir(), ".agentdock");
const SETTINGS_FILE = join(HOME, "bot.json");

/** What the bot needs in a server: read and answer, in threads it starts. Nothing administrative. */
export const BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AddReactions,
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
      allow: { type: "string" },
      "codex-path": { type: "string" },
      "antigravity-path": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, what] = positionals;
  if (values.help || !command) return console.log(USAGE);

  if (command === "install" || command === "login") {
    if (what !== "antigravity") return fail(`Usage: agentdock ${command} antigravity`);
    if (command === "login") return login(values["antigravity-path"]);
    await installAntigravity((message) => console.log(message));
    return console.log("Installed. Next, sign in: agentdock login antigravity");
  }

  if (command === "invite") {
    const saved = load();
    const id = saved && applicationIdFrom(saved.token);
    if (!id) return fail("Set up your bot first: agentdock setup");
    return console.log(`Open this to add your bot to a server (you need Manage Server there, or send it to someone who has it):\n${inviteLink(id)}`);
  }

  if (command === "start") {
    const saved = load();
    if (!saved) return fail("Set up your bot first: agentdock setup");
    const allows = values.allow ? parseCeiling(values.allow) : (saved.allows ?? "full");
    const projectsDir = values.projects ? resolve(values.projects) : saved.projectsDir;
    if (allows !== (saved.allows ?? "full") || projectsDir !== saved.projectsDir) save({ ...saved, allows, projectsDir });
    console.log(`Agents work in the folders inside ${projectsDir}.`);
    console.log(`Agents on this machine are allowed: ${CEILING_NAMES[allows]}.`);
    return runBot({ ...saved, allows, projectsDir }, HOME);
  }

  if (command === "setup") return setup(values);
  fail(`Unknown command "${command}".\n\n${USAGE}`);
}

async function setup(values: { projects?: string; agents?: string; allow?: string; "codex-path"?: string; "antigravity-path"?: string }) {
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
  const antigravityPath = values["antigravity-path"] ?? previous?.antigravityPath;
  const agents = await chooseAgents(values.agents, codexPath, antigravityPath);
  if (!agents.length) return fail("No agents found. Install and sign in to Claude Code (`claude`), Codex (`codex`) or Antigravity (`agentdock install antigravity`) first.");
  if (agents.includes("claude") && !(await new ClaudeRunner(undefined).signedIn().catch(() => true)))
    console.log("\nClaude Code isn't signed in on this machine yet. Run `claude` in a terminal and type /login; your bot can use it right after.");
  if (agents.includes("antigravity") && !antigravitySignedIn()) await login(antigravityPath);
  const projectsDir = await chooseProjects(values.projects, previous?.projectsDir);
  const allows = await chooseCeiling(values.allow);
  save({ token, projectsDir, agents, codexPath, allows, ...(antigravityPath ? { antigravityPath } : {}) });

  console.log(
    [
      "",
      `Your bot "${name}" is set up with ${agents.map((agent) => PROVIDER_NAMES[agent]).join(", ")}, working in the folders inside ${projectsDir}.`,
      "",
      "Add it to a server (you need Manage Server there, or send this link to someone who has it):",
      inviteLink(applicationId),
      "",
      "Then run it:  agentdock start",
      "Only you can use it at first. In Discord, /agents lets you pick the roles and people who can.",
    ].join("\n"),
  );
}

async function chooseAgents(flag: string | undefined, codexPath: string, antigravityPath: string | undefined): Promise<Provider[]> {
  if (flag) {
    const picked = flag.split(",").map((name) => name.trim());
    const unknown = picked.filter((name) => !(PROVIDERS as readonly string[]).includes(name));
    if (unknown.length) fail(`Unknown agent: ${unknown.join(", ")}. Use any of ${PROVIDERS.join(", ")}, comma-separated.`);
    return picked as Provider[];
  }
  const found: Provider[] = [];
  if (installed("claude") || existsSync(join(homedir(), ".claude"))) found.push("claude");
  if (installed(codexPath)) found.push("codex");
  if (findAntigravity(antigravityPath)) found.push("antigravity");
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

/**
 * The folder whose subfolders agents may work in. Asked rather than assumed, since it's the
 * boundary of what people in Discord can point the agents at.
 */
async function chooseProjects(flag: string | undefined, previous: string | undefined): Promise<string> {
  const suggested = resolve(flag ?? previous ?? process.cwd());
  let folder = suggested;
  if (!flag && process.stdin.isTTY) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    console.log("\nWhich folder holds your repos? Agents can work in the folders inside it, and nowhere else.");
    const answer = (await prompt.question(`Folder [${suggested}]: `)).trim();
    prompt.close();
    if (answer) folder = resolve(answer.replace(/^~(?=$|\/)/, homedir()));
  }
  const found = existsSync(folder) ? new Projects(folder).list().map((project) => project.name) : undefined;
  if (!found) return fail(`There's no folder at ${folder}.`);
  console.log(
    found.length
      ? `Agents can work in ${found.length} folder${found.length === 1 ? "" : "s"}: ${found.slice(0, 8).join(", ")}${found.length > 8 ? ", …" : ""}`
      : `${folder} has no folders inside yet; agents can create one when asked ("new directory my-app").`,
  );
  return folder;
}

function parseCeiling(value: string): Ceiling {
  if ((CEILINGS as readonly string[]).includes(value)) return value as Ceiling;
  return fail(`Unknown --allow level "${value}". Use read, edits or full.`);
}

/** Decided on this machine; nothing sent from Discord can raise it. */
async function chooseCeiling(flag: string | undefined): Promise<Ceiling> {
  if (flag) return parseCeiling(flag);
  if (!process.stdin.isTTY) return "full";
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  console.log("\nWhat may agents do on this machine? Nothing sent from Discord can go beyond this.");
  console.log("  1. Read only: look at files and answer");
  console.log("  2. Read and edit files, never run commands");
  console.log("  3. Everything, with your approval in Discord (default)");
  const answer = (await prompt.question("Choose 1, 2 or 3: ")).trim();
  prompt.close();
  return answer === "1" ? "read" : answer === "2" ? "edits" : "full";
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
  if (!runtime) return fail("Antigravity isn't installed here. Run `agentdock install antigravity` first.");
  console.log("Signing in to Antigravity with your Google account. Finish in the browser window that opens…");
  await signInToAntigravity(runtime, (url) => console.log(`If no browser opened, open this link on this computer:\n${url}`));
  console.log("Signed in to Antigravity.");
}

function installed(command: string): boolean {
  return spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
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
