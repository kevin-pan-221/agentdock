import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { antigravitySignedIn, AntigravityRunner, findAntigravity, signInToAntigravity } from "../agents/antigravity.js";
import { installAntigravity } from "../agents/antigravity-install.js";
import { ClaudeRunner } from "../agents/claude.js";
import { CodexAppServer, CodexRunner } from "../agents/codex.js";
import { PROVIDER_NAMES, PROVIDERS, type AgentRunner, type Provider } from "../agents/types.js";
import { LocalHost } from "../hosts/local.js";
import { Projects } from "../projects.js";
import { Connector } from "./client.js";

const USAGE = `AgentDock connector: shares the Claude Code, Codex and Antigravity on this machine with your Discord server.

  agentdock connect <code> --server <url>   Connect this machine (get the command from /agents in Discord)
  agentdock start                           Reconnect with the saved settings
  agentdock forget                          Delete the saved settings from this machine
  agentdock install antigravity             Download Google's Antigravity runtime (about 110 MB)
  agentdock login antigravity               Sign in to Antigravity with your Google account

Options for connect:
  --projects <dir>          Folder holding your repos; each folder in it is a project (default: here)
  --agents <list>           Any of claude, codex, antigravity, comma-separated (default: ask)
  --codex-path <path>       The Codex CLI, if it isn't on your PATH
  --antigravity-path <dir>  Antigravity's runtime folder, if it isn't found on its own`;

interface Saved {
  server: string;
  token: string;
  projectsDir: string;
  agents: Provider[];
  codexPath: string;
  antigravityPath?: string;
}

const CONFIG_DIR = join(homedir(), ".agentdock");
const CONFIG_FILE = join(CONFIG_DIR, "connector.json");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      server: { type: "string" },
      projects: { type: "string" },
      agents: { type: "string" },
      "codex-path": { type: "string" },
      "antigravity-path": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, code] = positionals;
  if (values.help || !command) return console.log(USAGE);

  if (command === "forget") {
    rmSync(CONFIG_FILE, { force: true });
    return console.log("Deleted the saved AgentDock settings. Remove this machine in Discord with /agents remove.");
  }

  if (command === "install" || command === "login") {
    if (code !== "antigravity") return fail(`Usage: agentdock ${command} antigravity`);
    if (command === "install") {
      const runtime = await installAntigravity((message) => console.log(message));
      console.log(`Installed. Next, sign in: agentdock login antigravity`);
      return void runtime;
    }
    return login(values["antigravity-path"]);
  }

  if (command === "start") {
    const saved = load();
    if (!saved) return fail("This machine isn't connected yet. Run /agents in Discord and press Connect a machine.");
    return run(saved, { token: saved.token });
  }

  if (command === "connect") {
    if (!code || !values.server) return fail("Usage: agentdock connect <code> --server <url>. Copy the full command from /agents in Discord.");
    const codexPath = values["codex-path"] ?? "codex";
    const antigravityPath = values["antigravity-path"];
    const projectsDir = resolve(values.projects ?? process.cwd());
    const agents = await chooseAgents(values.agents, codexPath, antigravityPath);
    if (!agents.length)
      return fail("Nothing to share. Install and sign in to Claude Code (`claude`), Codex (`codex`) or Antigravity (`agentdock install antigravity`) first.");
    if (agents.includes("antigravity") && !antigravitySignedIn()) await login(antigravityPath);
    const projects = new Projects(projectsDir).list();
    console.log(`Projects: ${projects.length ? projects.map((project) => project.name).join(", ") : "none yet"} (from ${projectsDir})`);
    return run({ server: values.server, token: "", projectsDir, agents, codexPath, ...(antigravityPath ? { antigravityPath } : {}) }, { code });
  }

  fail(`Unknown command "${command}".\n\n${USAGE}`);
}

function run(settings: Saved, credential: { code: string } | { token: string }) {
  const runners: Partial<Record<Provider, AgentRunner>> = {};
  if (settings.agents.includes("claude")) runners.claude = new ClaudeRunner(undefined);
  if (settings.agents.includes("codex")) runners.codex = new CodexRunner(new CodexAppServer(settings.codexPath), undefined);
  if (settings.agents.includes("antigravity")) runners.antigravity = new AntigravityRunner(findAntigravity(settings.antigravityPath));
  const host = new LocalHost(runners, new Projects(settings.projectsDir));
  const connector = new Connector(settings.server, credential, host, hostname(), {
    welcome(agents, token) {
      if (token) save({ ...settings, token });
      const names = agents.map((agent) => `@${agent.name}`).join(", ");
      console.log(`Connected. Ping ${names} in Discord. Keep this running; next time, start it with \`agentdock start\`.`);
    },
    rejected(reason) {
      console.error(reason);
      void shutdown(1);
    },
    disconnected(retryInMs) {
      console.log(`Lost the connection to AgentDock; retrying in ${Math.round(retryInMs / 1000)}s…`);
    },
  });
  const shutdown = async (exitCode = 0) => {
    connector.stop();
    await host.close();
    process.exit(exitCode);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  connector.start();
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
  const shared: Provider[] = [];
  for (const provider of found) {
    const answer = await prompt.question(`Share ${PROVIDER_NAMES[provider]} from this machine? [Y/n] `);
    if (!/^n/i.test(answer.trim())) shared.push(provider);
  }
  prompt.close();
  return shared;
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

function load(): Saved | undefined {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Saved;
  } catch {
    return undefined;
  }
}

/** The token lets this machine run agents for the server, so only this user may read it. */
function save(settings: Saved) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

await main();
