import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionFlagsBits } from "discord.js";
import { applicationIdFrom, BOT_PERMISSIONS, inviteLink, projectFolderChoices, resolveFolder } from "../src/cli.js";
import { GET_AGENTDOCK, help } from "../src/discord/commands.js";

test("the invite link comes from the token alone and asks for nothing administrative beyond Manage Roles and Manage Channels", () => {
  const id = "123456789012345678";
  const token = `${Buffer.from(id).toString("base64").replace(/=+$/, "")}.abcdef.ghijklmnopqrstuvwxyz`;
  assert.equal(applicationIdFrom(token), id);
  assert.equal(applicationIdFrom("not a token"), undefined);
  assert.equal(inviteLink(id), `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot+applications.commands&permissions=${BOT_PERMISSIONS}`);
  // Manage Roles is for each agent's @name role, Manage Channels for the shared #tasks and
  // #alerts, Manage Webhooks for instant alerts; the bot only edits roles, channels and webhooks it made.
  for (const flag of [PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.AttachFiles])
    assert.equal(BOT_PERMISSIONS & flag, flag);
  for (const flag of [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageMessages])
    assert.equal(BOT_PERMISSIONS & flag, 0n);
});

test("every bot's /help tells people how to get their own, keeping the token out of Discord", () => {
  const text = help("<@1>");
  assert.match(text, new RegExp(`${GET_AGENTDOCK} setup`));
  assert.match(text, new RegExp(`${GET_AGENTDOCK} start`));
  assert.match(text, /never paste it in Discord/);
});

test("setup offers the folders that hold repos, most first, never home itself", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  for (const repo of ["a", "b", "c"]) mkdirSync(join(home, "Desktop", "Projects", repo, ".git"), { recursive: true });
  mkdirSync(join(home, "repos", "one", ".git"), { recursive: true });
  mkdirSync(join(home, "src"));
  mkdirSync(join(home, "notes", ".git"), { recursive: true });
  const choices = projectFolderChoices(home, home, home);
  assert.deepEqual(choices, [
    { folder: join(home, "Desktop", "Projects"), repos: 3 },
    { folder: join(home, "repos"), repos: 1 },
  ], "an earlier setup that saved the home folder isn't offered again, nor an empty ~/src");
  assert.deepEqual(projectFolderChoices(home, join(home, "notes"), undefined)[1], { folder: join(home, "notes"), repos: 1 }, "a repo counts as one");
});

test("a typed folder may use ~, be relative, or be home-relative written like an absolute path", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(home, "Desktop", "Projects"), { recursive: true });
  const projects = join(home, "Desktop", "Projects");
  assert.equal(resolveFolder("~/Desktop/Projects", home, "/"), projects);
  assert.equal(resolveFolder("/Desktop/Projects", home, "/"), projects, "the mistake from a real setup");
  assert.equal(resolveFolder("Projects", home, join(home, "Desktop")), projects);
  assert.equal(resolveFolder("'~/Desktop/Projects'", home, "/"), projects, "quotes from a pasted path");
  assert.equal(resolveFolder("/nowhere/at/all", home, "/"), undefined);
});

test("/alerts connect requires the channel its alerts go to", async () => {
  const { COMMANDS } = await import("../src/discord/commands.js");
  const alerts = COMMANDS.find((command) => command.name === "alerts") as { options?: { name: string; options?: { name: string; type: number; required?: boolean }[] }[] };
  const connect = alerts.options?.find((option) => option.name === "connect");
  assert.deepEqual(connect?.options?.map(({ name, type, required }) => ({ name, type, required })), [
    { name: "repo", type: 3, required: true },
    { name: "channel", type: 7, required: true },
  ]);
});
