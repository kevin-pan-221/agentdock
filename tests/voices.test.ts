import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnyThreadChannel } from "discord.js";
import { Voices } from "../src/discord/voices.js";
import { Store } from "../src/store.js";

test("an agent's message pings only the people it was allowed to, never @everyone", async () => {
  const sent: { content: string; allowedMentions: { parse: string[]; users: string[] } }[] = [];
  // No forum or text channel parent, so it posts as AgentDock with the agent's name in front.
  const thread = {
    id: "t",
    parent: null,
    send: async (options: (typeof sent)[number]) => (sent.push(options), { edit: async () => {} }),
  } as unknown as AnyThreadChannel;
  const sink = await new Voices(new Store(":memory:")).sink(thread, { name: "bub", provider: "claude" }, (id) => id === "1");
  await sink.send("<@1> and <@2>, @everyone: done.");
  assert.deepEqual(sent[0]?.allowedMentions, { parse: [], users: ["1"] });
});
