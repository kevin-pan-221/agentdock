import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionFlagsBits } from "discord.js";
import { applicationIdFrom, BOT_PERMISSIONS, inviteLink, suggestedProjectsFolder } from "../src/cli.js";
import { GET_AGENTDOCK, help } from "../src/discord/commands.js";

test("the invite link comes from the token alone and asks for nothing administrative beyond Manage Roles", () => {
  const id = "123456789012345678";
  const token = `${Buffer.from(id).toString("base64").replace(/=+$/, "")}.abcdef.ghijklmnopqrstuvwxyz`;
  assert.equal(applicationIdFrom(token), id);
  assert.equal(applicationIdFrom("not a token"), undefined);
  assert.equal(inviteLink(id), `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot+applications.commands&permissions=${BOT_PERMISSIONS}`);
  // Manage Roles is for each agent's @name role; the bot only edits roles it made.
  assert.equal(BOT_PERMISSIONS & PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageRoles);
  for (const flag of [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ManageGuild])
    assert.equal(BOT_PERMISSIONS & flag, 0n);
});

test("every bot's /help tells people how to get their own, keeping the token out of Discord", () => {
  const text = help("<@1>");
  assert.match(text, new RegExp(`${GET_AGENTDOCK} setup`));
  assert.match(text, new RegExp(`${GET_AGENTDOCK} start`));
  assert.match(text, /never paste it in Discord/);
});

test("setup suggests where repos usually live, else the current folder", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  assert.equal(suggestedProjectsFolder(home, "/here"), "/here");
  mkdirSync(join(home, "Desktop", "Projects"), { recursive: true });
  assert.equal(suggestedProjectsFolder(home, "/here"), join(home, "Desktop", "Projects"));
  mkdirSync(join(home, "code"));
  assert.equal(suggestedProjectsFolder(home, "/here"), join(home, "code"), "~/code comes first");
});
