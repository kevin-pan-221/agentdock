import { sep } from "node:path";
import { findCommand } from "./agents/locate.js";

/** How someone without AgentDock installed runs it. */
export const NPX_AGENTDOCK = "npx github:kevin-pan-221/agentdock";

/**
 * AgentDock's command, the way this person can run it: `agentdock` when it's installed, else the
 * npx command, since most people start with npx and have no `agentdock` to type.
 */
export function agentdock(subcommand?: string, env = { argv1: process.argv[1] ?? "", npmCommand: process.env.npm_command, installed: () => Boolean(findCommand("agentdock")) }): string {
  const viaNpx = env.argv1.includes(`${sep}_npx${sep}`) || env.npmCommand === "exec";
  const base = !viaNpx && env.installed() ? "agentdock" : NPX_AGENTDOCK;
  return subcommand ? `${base} ${subcommand}` : base;
}
