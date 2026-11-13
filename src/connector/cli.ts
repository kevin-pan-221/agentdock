import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { ClaudeRunner } from "../agents/claude.js";
import { CodexAppServer, CodexRunner } from "../agents/codex.js";
import { PROVIDER_NAMES, type AgentRunner, type Provider } from "../agents/types.js";
import { LocalHost } from "../hosts/local.js";
import { Projects } from "../projects.js";
import { Connector } from "./client.js";

const USAGE = `AgentDock connector: shares the Claude Code and Codex on this machine with your Discord server.

  agentdock connect <code> --server <url>   Connect this machine (get the command from /agents connect)
  agentdock start                           Reconnect with the saved settings
  agentdock forget                          Delete the saved settings from this machine

Options for connect:
  --projects <dir>     Folder holding your repos; each folder in it is a project (default: here)
  --agents <list>      claude, codex, or claude,codex (default: ask)
  --codex-path <path>  The Codex CLI, if it isn't on your PATH`;

interface Saved {
  server: string;
  token: string;
  projectsDir: string;
  agents: Provider[];
  codexPath: string;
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
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, code] = positionals;
  if (values.help || !command) return console.log(USAGE);

  if (command === "forget") {
    rmSync(CONFIG_FILE, { force: true });
    return console.log("Deleted the saved AgentDock settings. Remove this machine in Discord with /agents remove.");
  }

  if (command === "start") {
    const saved = load();
    if (!saved) return fail("This machine isn't connected yet. Run /agents connect in Discord to get a connect command.");
    return run(saved, { token: saved.token });
  }

  if (command === "connect") {
    if (!code || !values.server) return fail("Usage: agentdock connect <code> --server <url>. Copy the full command from /agents connect.");
    const codexPath = values["codex-path"] ?? "codex";
    const projectsDir = resolve(values.projects ?? process.cwd());
    const agents = await chooseAgents(values.agents, codexPath);
    if (!agents.length) return fail("Nothing to share. Install and sign in to Claude Code (`claude`) or Codex (`codex`) first.");
    const projects = new Projects(projectsDir).list();
    console.log(`Projects: ${projects.length ? projects.map((project) => project.name).join(", ") : "none yet"} (from ${projectsDir})`);
    return run({ server: values.server, token: "", projectsDir, agents, codexPath }, { code });
  }

  fail(`Unknown command "${command}".\n\n${USAGE}`);
}

function run(settings: Saved, credential: { code: string } | { token: string }) {
  const runners: Partial<Record<Provider, AgentRunner>> = {};
  if (settings.agents.includes("claude")) runners.claude = new ClaudeRunner(undefined);
  if (settings.agents.includes("codex")) runners.codex = new CodexRunner(new CodexAppServer(settings.codexPath), undefined);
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

async function chooseAgents(flag: string | undefined, codexPath: string): Promise<Provider[]> {
  if (flag) {
    const picked = flag.split(",").map((name) => name.trim());
    const unknown = picked.filter((name) => name !== "claude" && name !== "codex");
    if (unknown.length) fail(`Unknown agent: ${unknown.join(", ")}. Use claude, codex, or claude,codex.`);
    return picked as Provider[];
  }
  const found: Provider[] = [];
  if (installed("claude") || existsSync(join(homedir(), ".claude"))) found.push("claude");
  if (installed(codexPath)) found.push("codex");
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
