import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";
import { applicationIdFrom, BOT_PERMISSIONS, inviteLink } from "../src/cli.js";
import { onboarding } from "../src/discord/hub-commands.js";

test("the invite link comes from the token alone and asks for nothing administrative", () => {
  const id = "123456789012345678";
  const token = `${Buffer.from(id).toString("base64").replace(/=+$/, "")}.abcdef.ghijklmnopqrstuvwxyz`;
  assert.equal(applicationIdFrom(token), id);
  assert.equal(applicationIdFrom("not a token"), undefined);
  assert.equal(inviteLink(id), `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot+applications.commands&permissions=${BOT_PERMISSIONS}`);
  for (const flag of [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ManageGuild])
    assert.equal(BOT_PERMISSIONS & flag, 0n);
});

test("onboarding gives the commands to run and keeps the token out of Discord", () => {
  const text = onboarding("npx @you/agentdock");
  assert.match(text, /npx @you\/agentdock setup/);
  assert.match(text, /npx @you\/agentdock start/);
  assert.match(text, /don't paste it here or anywhere in Discord/);
});
