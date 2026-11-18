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
        { id: "1", username: "bubby", displayName: "Bub" },
        { id: "2", username: "bubbles", displayName: "Bubbles" },
        { id: "3", username: "helper", displayName: "Helper", bot: true },
      ],
      searches,
    ),
    [{ name: "kevin.pan", mention: "<@9>" }],
  );
  names.scan("@bubby @Bubbles. @kevin.pan @everyone @here @helper <@123> email@bubby.com");
  names.scan("@bubby again");
  await names.settle();
  assert.deepEqual(searches, ["bubby", "Bubbles", "helper"]);
  assert.deepEqual(names.list.map((entry) => `${entry.name}=${entry.mention}`), ["kevin.pan=<@9>", "bubby=<@1>", "Bubbles=<@2>", "helper=<@3>"], "bots count: that's how another agent is brought in");
});

test("punctuation in usernames doesn't stop a match, and a single search result is taken", async () => {
  const searches: string[] = [];
  const names = new MemberNames(guild([{ id: "7", username: "_bubby.", displayName: "_bubby." }], searches), []);
  names.scan("@bubby, the keys are exposed");
  await names.settle();
  assert.deepEqual(names.list, [{ name: "bubby", mention: "<@7>" }]);
});

test("someone's agent by its @name is its role, without searching members", async () => {
  const searches: string[] = [];
  const names = new MemberNames(
    guild([{ id: "1", username: "bub", displayName: "Bub" }], searches, [
      { id: "50", name: "bub-codex", mentionable: true, managed: false },
      { id: "51", name: "bub-agents", mentionable: false, managed: true },
    ]),
    [],
  );
  names.scan("@bub-codex can you review this? thanks @bub.");
  await names.settle();
  assert.deepEqual(searches, ["bub"]);
  assert.deepEqual(names.list.map((entry) => `${entry.name}=${entry.mention}`), ["bub-codex=<@&50>", "bub=<@1>"]);
});

test("@nic-agents is looked up whole, never as @nic", async () => {
  const searches: string[] = [];
  const names = new MemberNames(
    guild(
      [
        { id: "1", username: "nic", displayName: "Nic" },
        { id: "2", username: "nic-agents", displayName: "nic-agents", bot: true },
      ],
      searches,
    ),
    [],
  );
  names.scan("@nic-agents can you review this?");
  await names.settle();
  assert.deepEqual(searches, ["nic-agents"]);
  assert.deepEqual(names.list, [{ name: "nic-agents", mention: "<@2>" }]);
});
