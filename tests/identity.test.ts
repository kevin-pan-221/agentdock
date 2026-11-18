import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientApplication } from "discord.js";
import { resolveOwner } from "../src/discord/identity.js";

const app = (owner: unknown) => ({ owner }) as Pick<ClientApplication, "owner">;

test("the owner defaults to the bot application's owner", () => {
  assert.equal(resolveOwner(undefined, app({ id: "111" })), "111");
  assert.equal(resolveOwner("222", app({ id: "111" })), "222");
  assert.throws(() => resolveOwner(undefined, app(null)), /OWNER_DISCORD_ID/);
});

