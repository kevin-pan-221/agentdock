import { z } from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (Developer Mode > Copy ID)");

const Env = z.object({
  DISCORD_TOKEN: z.string().min(50, "is missing; paste your bot token into .env"),
  OWNER_DISCORD_ID: snowflake,
  GUILD_ID: snowflake,
  /** Where the bot keeps its SQLite state. Relative to the project folder. */
  DATA_DIR: z.string().default(".data"),
  DEFAULT_AGENT: z.enum(["claude", "codex"]).default("claude"),
  /** Leave unset to use each CLI's own default model. */
  CLAUDE_MODEL: z.string().min(1).optional(),
  CODEX_MODEL: z.string().min(1).optional(),
  /** The Codex CLI to run; defaults to `codex` on PATH. */
  CODEX_PATH: z.string().min(1).default("codex"),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((issue) => `  ${issue.path.join(".")} ${issue.message}`);
  throw new Error(`Fix these settings in .env:\n${problems.join("\n")}`);
}
