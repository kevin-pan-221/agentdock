import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readShared, saveAttachments } from "../src/files.js";

const folder = () => mkdtempSync(join(tmpdir(), "agentdock-files-"));
const discord = (name: string) => `https://cdn.discordapp.com/attachments/1/2/${name}`;
const serve = (body: string) => (async () => new Response(body)) as typeof fetch;

test("people's attachments land in the directory's uploads, kept out of git, under names that can't escape", async () => {
  const dir = folder();
  const { saved, problems } = await saveAttachments(
    dir,
    [
      { name: "screen shot.png", url: discord("a.png"), size: 3 },
      { name: "screen shot.png", url: discord("b.png"), size: 3 },
      { name: "../../.bashrc", url: discord("c"), size: 3 },
    ],
    serve("img"),
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(saved, [".agentdock/uploads/screen_shot.png", ".agentdock/uploads/screen_shot-2.png", ".agentdock/uploads/bashrc"]);
  assert.equal(readFileSync(join(dir, saved[0]!), "utf8"), "img");
  assert.equal(readFileSync(join(dir, ".agentdock/.gitignore"), "utf8"), "*\n");
});

test("only Discord's own file hosts are fetched, and only files under the size cap", async () => {
  const dir = folder();
  let fetched = 0;
  const { saved, problems } = await saveAttachments(
    dir,
    [
      { name: "x.png", url: "https://evil.example/x.png", size: 3 },
      { name: "big.mov", url: discord("big.mov"), size: 30 * 1024 * 1024 },
    ],
    (async () => (fetched++, new Response("no"))) as typeof fetch,
  );
  assert.deepEqual(saved, []);
  assert.equal(fetched, 0);
  assert.match(problems.join("\n"), /`x\.png` isn't a Discord upload/);
  assert.match(problems.join("\n"), /`big\.mov` is over 25 MB/);
});

test("an agent can post files from inside its directory, but nothing outside it, hidden, key-like or too big", () => {
  const dir = folder();
  mkdirSync(join(dir, "out"));
  writeFileSync(join(dir, "out/chart.png"), "png");
  writeFileSync(join(dir, ".env"), "TOKEN=1");
  writeFileSync(join(dir, "deploy.pem"), "key");
  writeFileSync(join(dir, "huge.bin"), "");
  truncateSync(join(dir, "huge.bin"), 11 * 1024 * 1024);
  const outside = folder();
  writeFileSync(join(outside, "notes.txt"), "private");
  symlinkSync(join(outside, "notes.txt"), join(dir, "link.txt"));

  const chart = readShared(dir, "out/chart.png");
  assert.equal(typeof chart === "string" ? chart : chart.name, "chart.png");
  assert.equal(typeof readShared(dir, join(dir, "out/chart.png")), "object", "an absolute path inside works too");
  assert.equal(readShared(dir, "../no-such-file"), "there's no such file");
  assert.equal(readShared(dir, join(outside, "notes.txt")), "it's outside this thread's directory");
  assert.equal(readShared(dir, "link.txt"), "it's outside this thread's directory", "a symlink out is still outside");
  assert.equal(readShared(dir, ".env"), "hidden files aren't shared");
  assert.equal(readShared(dir, "deploy.pem"), "it looks like it holds a key or credentials");
  assert.equal(readShared(dir, "huge.bin"), "it's over Discord's 10 MB limit");
  assert.equal(readShared(dir, "out"), "it isn't a file");
});
