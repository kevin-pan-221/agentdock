import assert from "node:assert/strict";
import { test } from "node:test";
import type { Guild } from "discord.js";
import { MemberNames } from "../src/discord/names.js";

const guild = (
  members: { id: string; username: string; displayName: string; bot?: boolean }[],
  searches: string[],
  roles: { id: string; name: string; mentionable: boolean; managed: boolean }[] = [],
) =>
  ({
    roles: { cache: { find: (match: (role: (typeof roles)[number]) => boolean) => roles.find(match) } },
    members: {
      search: async ({ query }: { query: string }) => {
        searches.push(query);
        return new Map(
          members
            .filter((member) => member.username.replace(/^_/, "").startsWith(query.toLowerCase()) || member.displayName.toLowerCase().startsWith(query.toLowerCase()))
            .map((member) => [member.id, { id: member.id, displayName: member.displayName, user: { username: member.username, bot: member.bot ?? false } }]),
        );
      },
    },
  }) as unknown as Pick<Guild, "members" | "roles">;

test("@names are looked up once each, by exact username or display name", async () => {
  const searches: string[] = [];
  const names = new MemberNames(
    guild(
      [
        { id: "1", username: "robin", displayName: "Rob" },
        { id: "2", username: "bubbles", displayName: "Robbie" },
        { id: "3", username: "helper", displayName: "Helper", bot: true },
      ],
      searches,
    ),
    [{ name: "sam.park", mention: "<@9>" }],
  );
  names.scan("@robin @Robbie. @sam.park @everyone @here @helper <@123> email@robin.com");
  names.scan("@robin again");
  await names.settle();
  assert.deepEqual(searches, ["robin", "Robbie", "helper"]);
  assert.deepEqual(names.list.map((entry) => `${entry.name}=${entry.mention}`), ["sam.park=<@9>", "robin=<@1>", "Robbie=<@2>", "helper=<@3>"], "bots count: that's how another agent is brought in");
});

test("punctuation in usernames doesn't stop a match, and a single search result is taken", async () => {
  const searches: string[] = [];
  const names = new MemberNames(guild([{ id: "7", username: "_robin.", displayName: "_robin." }], searches), []);
  names.scan("@robin, the keys are exposed");
  await names.settle();
  assert.deepEqual(names.list, [{ name: "robin", mention: "<@7>" }]);
});

test("someone's agent by its @name is its role, without searching members", async () => {
  const searches: string[] = [];
  const names = new MemberNames(
    guild([{ id: "1", username: "rob", displayName: "Rob" }], searches, [
      { id: "50", name: "rob-codex", mentionable: true, managed: false },
      { id: "51", name: "rob-agents", mentionable: false, managed: true },
    ]),
    [],
  );
  names.scan("@rob-codex can you review this? thanks @rob.");
  await names.settle();
  assert.deepEqual(searches, ["rob"]);
  assert.deepEqual(names.list.map((entry) => `${entry.name}=${entry.mention}`), ["rob-codex=<@&50>", "rob=<@1>"]);
});

test("@lee-agents is looked up whole, never as @lee", async () => {
  const searches: string[] = [];
  const names = new MemberNames(
    guild(
      [
        { id: "1", username: "lee", displayName: "Lee" },
        { id: "2", username: "lee-agents", displayName: "lee-agents", bot: true },
      ],
      searches,
    ),
    [],
  );
  names.scan("@lee-agents can you review this?");
  await names.settle();
  assert.deepEqual(searches, ["lee-agents"]);
  assert.deepEqual(names.list, [{ name: "lee-agents", mention: "<@2>" }]);
});
