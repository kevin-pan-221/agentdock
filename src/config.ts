import { homedir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { PROVIDERS } from "./agents/types.js";

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (Developer Mode > Copy ID)");

const Env = z.object({
  DISCORD_TOKEN: z.string().min(50, "is missing; paste your bot token into .env"),
  /** Defaults to whoever owns the bot application in the Discord developer portal. */
  OWNER_DISCORD_ID: snowflake.optional(),
  /** Defaults to the only server the bot is in. */
  GUILD_ID: snowflake.optional(),
  /** Where the bot keeps its SQLite state. Relative to the project folder. */
  DATA_DIR: z.string().default(".data"),
  /** Every folder inside it is a project agents can work in. Defaults to just the bot's own folder. */
  PROJECTS_DIR: z
    .string()
    .transform((path) => resolve(path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path))
    .optional(),
  /** Agents AgentDock runs itself, for its owner: any of claude, codex, antigravity (comma-separated), or none. */
  LOCAL_AGENTS: z
    .string()
    .default("claude,codex")
    .transform((value) => (value.trim() === "none" ? [] : value.split(",").map((name) => name.trim())))
    .pipe(z.array(z.enum(PROVIDERS))),
  /** Where connectors reach AgentDock. Only this machine by default; a tunnel or proxy exposes it. */
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().default("127.0.0.1"),
  /** The public address of PORT, e.g. https://agentdock.example.com, shown in connect commands. */
  PUBLIC_URL: z.string().url().optional(),
  /** How others run the connector, e.g. `npx @you/agentdock`. Defaults to this copy, which only works here. */
  CONNECT_COMMAND: z.string().optional(),
  /** Leave unset to use each CLI's own default model. */
  CLAUDE_MODEL: z.string().min(1).optional(),
  CODEX_MODEL: z.string().min(1).optional(),
  /** The Codex CLI to run; defaults to `codex` on PATH. */
  CODEX_PATH: z.string().min(1).default("codex"),
  /** Google's Antigravity runtime folder; found automatically when installed with `agentdock install antigravity`. */
  ANTIGRAVITY_PATH: z.string().min(1).optional(),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` with nothing after it means "not set", as it does in .env.example.
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const parsed = Env.safeParse(set);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((issue) => `  ${issue.path.join(".")} ${issue.message}`);
  throw new Error(`Fix these settings in .env:\n${problems.join("\n")}`);
}
