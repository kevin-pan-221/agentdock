import assert from "node:assert/strict";
import { test } from "node:test";
import { Collection, type ClientApplication } from "discord.js";
import { pickGuild, resolveOwner } from "../src/discord/identity.js";

const app = (owner: unknown) => ({ owner }) as Pick<ClientApplication, "owner">;
const guilds = (...ids: string[]) => new Collection(ids.map((id) => [id, { id, name: `Server ${id}` }]));

test("the owner defaults to the bot application's owner", () => {
  assert.equal(resolveOwner(undefined, app({ id: "111" })), "111");
  assert.equal(resolveOwner("222", app({ id: "111" })), "222");
  assert.throws(() => resolveOwner(undefined, app(null)), /OWNER_DISCORD_ID/);
});

test("the server defaults to the only one the bot is in", () => {
  assert.equal(pickGuild(undefined, guilds("1")), "1");
  assert.equal(pickGuild("2", guilds("1", "2")), "2");
  assert.throws(() => pickGuild(undefined, guilds()), /isn't in any server/);
  assert.throws(() => pickGuild(undefined, guilds("1", "2")), /Server 2/);
  assert.throws(() => pickGuild("3", guilds("1")), /isn't in server 3/);
});
