import { z } from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (Developer Mode > Copy ID)");

const Env = z.object({
  DISCORD_TOKEN: z.string().min(50, "is missing; paste your bot token into .env"),
  /** Defaults to whoever owns the bot application in the Discord developer portal. */
  OWNER_DISCORD_ID: snowflake.optional(),
  /** Defaults to the only server the bot is in. */
  GUILD_ID: snowflake.optional(),
  /** Where the bot keeps its SQLite state. Relative to the project folder. */
  DATA_DIR: z.string().default(".data"),
  /** How people run the AgentDock command line, shown in /setup. Defaults to this copy, which only works here. */
  AGENTDOCK_COMMAND: z.string().min(1).optional(),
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
