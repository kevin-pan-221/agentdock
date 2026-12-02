import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInText, helperState } from "../src/checkins.js";

const us = (content: string) => content.includes("<@999>");
const from = (authorId: string, at: number, content = "", titles: string[] = []) => ({ authorId, content, createdTimestamp: at, embeds: titles.map((title) => ({ title })) });

test("a helper that posted nothing since the brief is silent; its join note doesn't count", () => {
  const messages = [from("777", 5, "-# **lee's Codex** is in, and starts when @nova-codex hands it a part."), from("777", 1, "old, before the brief"), from("555", 20, "a person")];
  assert.deepEqual(helperState(messages, "777", 3, us), { state: "silent" });
});

test("a helper that mentioned us has reported; one still working is working; one done without a word finished", () => {
  assert.deepEqual(helperState([from("777", 10, "", ["Working"]), from("777", 30, "<@999> done: pushed b/B1")], "777", 3, us), { state: "reported" });
  assert.deepEqual(helperState([from("777", 10, "", ["Working"])], "777", 3, us), { state: "working" });
  assert.deepEqual(helperState([from("777", 10, "", ["Working"]), from("777", 40, "", ["Done"])], "777", 3, us), { state: "finished", outcome: "Done" });
});

test("the lead is told what happened and what to do instead of waiting", () => {
  assert.match(checkInText("@lee-agents", { state: "silent" }, "3m 0s"), /^@lee-agents hasn't answered your brief after 3m 0s: .*Don't mention it again for now\. Do its part yourself/);
  assert.match(checkInText("@lee-agents", { state: "finished", outcome: "Couldn't finish" }, "5m"), /its card says Couldn't finish\) but didn't mention you/);
});
