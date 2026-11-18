import assert from "node:assert/strict";
import { test } from "node:test";
import { stripMentions } from "../src/bot.js";

test("the request is what's left after the bot's mention or its role mention", () => {
  assert.equal(stripMentions("<@111> fix the login test", "111", ["222"]), "fix the login test");
  assert.equal(stripMentions("<@&222>, fix it", "111", ["222"]), "fix it", "picking the bot's role from autocomplete still counts");
  assert.equal(stripMentions("<@!111>: status", "111", [undefined]), "status");
  assert.equal(stripMentions("<@111> ask <@333> to review", "111", ["222"]), "ask <@333> to review", "other mentions stay");
});

test("several agents' @names at the start all come off the request", () => {
  assert.equal(stripMentions("<@&501> and <@&502> review the diff", "111", ["222", "501", "502"]), "review the diff");
  assert.equal(stripMentions("<@&501>, <@&502>: ship it", "111", ["222", "501", "502"]), "ship it");
});
