export interface Config {
  DISCORD_TOKEN: string;
  /** Defaults to whoever owns the bot application in the Discord developer portal. */
  OWNER_DISCORD_ID?: string;
  /** Defaults to the only server the bot is in. */
  GUILD_ID?: string;
  /** Where the bot keeps its SQLite state. Relative to the project folder. */
  DATA_DIR: string;
  /** How people run the AgentDock command line, shown in /setup. Defaults to this copy, which only works here. */
  AGENTDOCK_COMMAND?: string;
}

const SNOWFLAKE = /^\d{17,20}$/;

/** Reads the central bot's settings from the environment (.env). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` with nothing after it means "not set", as it does in .env.example.
  const value = (key: string) => env[key] || undefined;
  const problems: string[] = [];
  const token = value("DISCORD_TOKEN");
  if (!token || token.length < 50) problems.push("  DISCORD_TOKEN is missing; paste your bot token into .env");
  for (const key of ["OWNER_DISCORD_ID", "GUILD_ID"]) {
    const id = value(key);
    if (id && !SNOWFLAKE.test(id)) problems.push(`  ${key} must be a Discord ID (Developer Mode > Copy ID)`);
  }
  if (problems.length || !token) throw new Error(`Fix these settings in .env:\n${problems.join("\n")}`);
  const owner = value("OWNER_DISCORD_ID");
  const guild = value("GUILD_ID");
  const command = value("AGENTDOCK_COMMAND");
  return {
    DISCORD_TOKEN: token,
    DATA_DIR: value("DATA_DIR") ?? ".data",
    ...(owner ? { OWNER_DISCORD_ID: owner } : {}),
    ...(guild ? { GUILD_ID: guild } : {}),
    ...(command ? { AGENTDOCK_COMMAND: command } : {}),
  };
}
