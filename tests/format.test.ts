import assert from "node:assert/strict";
import { test } from "node:test";
import { shortPath, toDiscord } from "../src/discord/format.js";

/** As a host answers for a project kept in one folder. */
const inside = (folder: string) => (path: string) => (`${path}/`.startsWith(`${folder}/`) ? path.slice(folder.lastIndexOf("/") + 1) : undefined);
const inProject = inside("/Users/me/Desktop/Projects/webapp");

test("tables become lists Discord can show", () => {
  const table = [
    "**Suggested Remediation Priority**",
    "| Priority | Task | Target Component |",
    "| :--- | :--- | :--- |",
    "| **P0 - Critical** | Revoke & rotate exposed API keys | [`server/config.js`](file:///Users/me/Desktop/Projects/webapp/repo/render.yaml) |",
    "| P2 - Medium | Update dependencies (`npm audit fix`) | `client/package.json` |",
    "Done.",
  ].join("\n");
  assert.equal(
    toDiscord(table, { inProject }),
    [
      "**Suggested Remediation Priority**",
      "- **P0 - Critical** · Revoke & rotate exposed API keys · `webapp/repo/render.yaml`",
      "- **P2 - Medium** · Update dependencies (`npm audit fix`) · `client/package.json`",
      "Done.",
    ].join("\n"),
  );
  assert.equal(toDiscord("| Key | Value |\n|---|---|\n| port | 8080 |"), "- **port**: 8080");
});

test("local file links and paths start at the project", () => {
  assert.equal(
    toDiscord("Keys are in [`server/config.js`](file:///Users/me/Desktop/Projects/webapp/repo/server/config.js#L26-L27):", { inProject }),
    "Keys are in `webapp/repo/server/config.js:26-27`:",
  );
  assert.equal(
    toDiscord("Edited /Users/me/Desktop/Projects/webapp/repo/server/index.js and ran tests.", { inProject }),
    "Edited webapp/repo/server/index.js and ran tests.",
  );
  assert.equal(shortPath("file:///home/amy/code/other/x.ts#L3", inProject), "~/code/other/x.ts:3");
  assert.equal(shortPath("/Users/me/Desktop/Projects/webapp", inProject), "webapp");
  assert.equal(toDiscord("In ~/Movies/webapp/a.mp4, /Users/me/Movies/webapp and [here](/Users/me/Movies/webapp/b.mp4)", { inProject }), "In ~/Movies/webapp/a.mp4, /Users/me/Movies/webapp and `~/Movies/webapp/b.mp4`", "another folder of that name");
});

test("@names become mentions, longest name first, and code is left alone", () => {
  const mentions = [
    { name: "robin", mention: "<@&2>" },
    { name: "rob", mention: "<@&1>" },
    { name: "sam.park", mention: "<@9>" },
  ];
  assert.equal(toDiscord("@robin please check, cc @sam.park.", { mentions }), "<@&2> please check, cc <@9>.");
  assert.equal(toDiscord("Hey @Rob!", { mentions }), "Hey <@&1>!");
  assert.equal(toDiscord("email me@rob.com", { mentions }), "email me@rob.com");
  assert.equal(toDiscord("<@robin> and <@!sam.park> and <@123>", { mentions }), "<@&2> and <@9> and <@123>", "raw mentions with names resolve; real ones stay");
  assert.equal(toDiscord("```\n| a | b |\n|---|---|\n@rob\n```", { mentions }), "```\n| a | b |\n|---|---|\n@rob\n```");
});

test("remote URLs survive project path shortening in plain text, Markdown and autolinks", () => {
  for (const [project, url] of [
    ["agentdock", "https://github.com/kevin-pan-221/agentdock/issues/4"],
    ["shieldy", "https://github.com/OpiusCorp/shieldy/pull/4"],
    ["agentdock", "http://example.com/owner/agentdock/issues/4?next=/owner/agentdock/file#L3"],
    ["agentdock", "HTTPS://example.com/owner/agentdock/issues/4"],
  ]) {
    for (const link of [url!, `[issue](${url})`, `<${url}>`, `\`${url}\``]) {
      assert.equal(toDiscord(`${link} and /home/amy/code/${project}/src/a.ts`, { inProject: inside(`/home/amy/code/${project}`) }),
        `${link} and ${project}/src/a.ts`);
    }
  }
});

test("URLs keep @names and local-file links still shorten beside them", () => {
  const url = "https://example.com/@lee/agentdock/issues/4";
  assert.equal(toDiscord(`${url} [file](/home/amy/agentdock/src/a.ts#L3) @lee`, {
    inProject: inside("/home/amy/agentdock"), mentions: [{ name: "lee", mention: "<@1>" }],
  }), `${url} \`agentdock/src/a.ts:3\` <@1>`);
});

test("a known @name never catches the start of a longer one, like @lee in @lee-agents", () => {
  const mentions = [{ name: "lee", mention: "<@1>" }];
  assert.equal(toDiscord("@lee-agents can you review? cc @lee", { mentions }), "@lee-agents can you review? cc <@1>");
  assert.equal(toDiscord("thanks @lee.park and @lee.", { mentions }), "thanks @lee.park and <@1>.");
  assert.equal(
    toDiscord("@lee-agents can you review? cc @lee", { mentions: [...mentions, { name: "lee-agents", mention: "<@2>" }] }),
    "<@2> can you review? cc <@1>",
  );
});
