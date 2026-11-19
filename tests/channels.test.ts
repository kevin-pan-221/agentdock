import assert from "node:assert/strict";
import { test } from "node:test";
import { ChannelType, type Guild } from "discord.js";
import { ensureSharedChannels, sharedChannel } from "../src/discord/channels.js";

interface FakeChannel {
  id: string;
  name: string;
  type: ChannelType;
  topic?: string;
  parentId?: string | null;
  posts: number;
  messages: { fetch(): Promise<{ size: number }> };
  delete(): Promise<void>;
}

/**
 * A server whose channel list several bots share. `others` lists channels another bot creates
 * while this one is waiting, to play out two bots joining at once.
 */
function server(options: { canCreate?: boolean; existing?: [string, string, number?, string?][]; systemChannel?: { parentId: string } } = {}) {
  const channels = new Map<string, FakeChannel>();
  let nextId = 1000n;
  const add = (name: string, id = String(nextId++), posts = 0, parentId: string | null = null, type = ChannelType.GuildText) => {
    const channel: FakeChannel = {
      id,
      name,
      type,
      parentId,
      posts,
      messages: { fetch: async () => ({ size: channel.posts }) },
      delete: async () => void channels.delete(id),
    };
    channels.set(id, channel);
    return channel;
  };
  for (const [name, id, posts, parentId] of options.existing ?? []) add(name, id, posts, parentId);
  const created: string[] = [];
  const guild = {
    name: "Test",
    systemChannel: options.systemChannel ?? null,
    members: { me: { permissions: { has: () => options.canCreate ?? true } } },
    channels: {
      cache: { values: () => channels.values() },
      fetch: async () => channels,
      create: async ({ name, topic, parent }: { name: string; topic: string; parent?: string }) => {
        const channel = add(name, undefined, 0, parent ?? null);
        channel.topic = topic;
        created.push(name);
        return channel;
      },
    },
  } as unknown as Guild;
  return { guild, channels, created, add };
}

const instant = { wait: async () => {}, jitterMs: 0, settleMs: 0 };

test("existing #tasks and #alerts are reused, and running it again changes nothing", async () => {
  const { guild, created } = server({ existing: [["tasks", "10"], ["alerts", "11"]] });
  assert.deepEqual(await ensureSharedChannels(guild, instant), []);
  assert.deepEqual(await ensureSharedChannels(guild, instant), []);
  assert.deepEqual(created, []);
});

test("missing channels are created once, with a topic saying what they're for", async () => {
  const { guild, created, channels } = server({ existing: [["tasks", "10"]] });
  assert.deepEqual(await ensureSharedChannels(guild, instant), []);
  await ensureSharedChannels(guild, instant);
  assert.deepEqual(created, ["alerts"]);
  assert.match([...channels.values()].find((channel) => channel.name === "alerts")!.topic ?? "", /GitHub alerts \(pull requests, issues, commits\)/);
});

test("a new shared channel goes with the server's text channels, not above them", async () => {
  const placed = async (setup: Parameters<typeof server>[0], extra?: (add: ReturnType<typeof server>["add"]) => void) => {
    const { guild, channels, add } = server(setup);
    extra?.(add);
    await ensureSharedChannels(guild, instant);
    return [...channels.values()].find((channel) => channel.name === "alerts")?.parentId;
  };
  assert.equal(await placed({ existing: [["tasks", "10", 0, "cat-1"]], systemChannel: { parentId: "cat-2" } }), "cat-1", "beside #tasks first");
  assert.equal(await placed({ existing: [["tasks", "10"]], systemChannel: { parentId: "cat-2" } }), "cat-2", "else beside the system channel");
  assert.equal(await placed({ existing: [["tasks", "10"]] }, (add) => add("Text Channels", "cat-3", 0, null, ChannelType.GuildCategory)), "cat-3", "else in Text Channels");
  assert.equal(await placed({ existing: [["tasks", "10"]] }), null, "else at the top, as before");
});

test("without Manage Channels, nothing is created and the owner is told what still works", async () => {
  const { guild, created } = server({ canCreate: false, existing: [["alerts", "11"]] });
  const problems = await ensureSharedChannels(guild, instant);
  assert.deepEqual(created, []);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^There's no #tasks channel, and I can't create one without the Manage Channels permission\. Tasks open as threads on the message that asks instead\./);
});

test("when another bot creates the same channel at the same moment, the older stays and this bot removes its empty copy", async () => {
  const { guild, channels, add } = server();
  // The other bot's #tasks lands while this one waits after creating its own (with a lower,
  // older ID, as if it had been first).
  const racing = { ...instant, wait: async () => void (channels.size === 1 && [...channels.values()][0]!.name === "tasks" && add("tasks", "1")) };
  await ensureSharedChannels(guild, racing);
  assert.deepEqual([...channels.values()].filter((channel) => channel.name === "tasks").map((channel) => channel.id), ["1"]);
});

test("a duplicate that already has posts is never deleted", async () => {
  const { guild, channels, add } = server();
  const racing = {
    ...instant,
    wait: async () => {
      const mine = [...channels.values()].find((channel) => channel.name === "tasks");
      if (mine && channels.size === 1) {
        mine.posts = 1;
        add("tasks", "1");
      }
    },
  };
  await ensureSharedChannels(guild, racing);
  assert.equal([...channels.values()].filter((channel) => channel.name === "tasks").length, 2);
});

test("with several channels of one name, every bot picks the oldest", () => {
  const { guild } = server({ existing: [["tasks", "30"], ["tasks", "20"], ["general", "5"]] });
  assert.equal(sharedChannel(guild, "tasks")?.id, "20");
  assert.equal(sharedChannel(guild, "alerts"), undefined);
});
