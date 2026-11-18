import assert from "node:assert/strict";
import { test } from "node:test";
import { shortPath, toDiscord } from "../src/discord/format.js";

const project = "distro-cyber";

test("tables become lists Discord can show", () => {
  const table = [
    "**Suggested Remediation Priority**",
    "| Priority | Task | Target Component |",
    "| :--- | :--- | :--- |",
    "| **P0 - Critical** | Revoke & rotate exposed API keys | [`server/config.js`](file:///Users/kevinpan/Desktop/Projects/distro-cyber/repo/render.yaml) |",
    "| P2 - Medium | Update dependencies (`npm audit fix`) | `client/package.json` |",
    "Done.",
  ].join("\n");
  assert.equal(
    toDiscord(table, { project }),
    [
      "**Suggested Remediation Priority**",
      "- **P0 - Critical** · Revoke & rotate exposed API keys · `distro-cyber/repo/render.yaml`",
      "- **P2 - Medium** · Update dependencies (`npm audit fix`) · `client/package.json`",
      "Done.",
    ].join("\n"),
  );
  assert.equal(toDiscord("| Key | Value |\n|---|---|\n| port | 8080 |"), "- **port**: 8080");
});

test("local file links and paths start at the project", () => {
  assert.equal(
    toDiscord("Keys are in [`server/config.js`](file:///Users/kevinpan/Desktop/Projects/distro-cyber/repo/server/config.js#L26-L27):", { project }),
    "Keys are in `distro-cyber/repo/server/config.js:26-27`:",
  );
  assert.equal(
    toDiscord("Edited /Users/kevinpan/Desktop/Projects/distro-cyber/repo/server/index.js and ran tests.", { project }),
    "Edited distro-cyber/repo/server/index.js and ran tests.",
  );
  assert.equal(shortPath("file:///home/amy/code/other/x.ts#L3", project), "~/code/other/x.ts:3");
  assert.equal(shortPath("/Users/kevinpan/Desktop/Projects/distro-cyber", project), "distro-cyber");
});

test("@names become mentions, longest name first, and code is left alone", () => {
  const mentions = [
    { name: "bubby", mention: "<@&2>" },
    { name: "bub", mention: "<@&1>" },
    { name: "kevin.pan", mention: "<@9>" },
  ];
  assert.equal(toDiscord("@bubby please check, cc @kevin.pan.", { mentions }), "<@&2> please check, cc <@9>.");
  assert.equal(toDiscord("Hey @Bub!", { mentions }), "Hey <@&1>!");
  assert.equal(toDiscord("email me@bub.com", { mentions }), "email me@bub.com");
  assert.equal(toDiscord("<@bubby> and <@!kevin.pan> and <@123>", { mentions }), "<@&2> and <@9> and <@123>", "raw mentions with names resolve; real ones stay");
  assert.equal(toDiscord("```\n| a | b |\n|---|---|\n@bub\n```", { mentions }), "```\n| a | b |\n|---|---|\n@bub\n```");
});

test("a known @name never catches the start of a longer one, like @nic in @nic-agents", () => {
  const mentions = [{ name: "nic", mention: "<@1>" }];
  assert.equal(toDiscord("@nic-agents can you review? cc @nic", { mentions }), "@nic-agents can you review? cc <@1>");
  assert.equal(toDiscord("thanks @nic.pan and @nic.", { mentions }), "thanks @nic.pan and <@1>.");
  assert.equal(
    toDiscord("@nic-agents can you review? cc @nic", { mentions: [...mentions, { name: "nic-agents", mention: "<@2>" }] }),
    "<@2> can you review? cc <@1>",
  );
});
