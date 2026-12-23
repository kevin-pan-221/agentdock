import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLAUDE_SDK_VERSION, claudeSdkInstalled, claudeSignIn, findClaude } from "../src/agents/claudeSdk.js";

test("the SDK installed at runtime is the version the code is checked against", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(pkg.devDependencies["@anthropic-ai/claude-agent-sdk"], CLAUDE_SDK_VERSION);
  assert.equal(pkg.dependencies?.["@anthropic-ai/claude-agent-sdk"], undefined, "not installed with AgentDock: it bundles a 330 MB Claude Code");
});

test("the SDK counts as installed only once its files are there", () => {
  assert.equal(claudeSdkInstalled(mkdtempSync(join(tmpdir(), "home-"))), false);
});

test("the Claude app's own Claude Code is used when there's no other: the newest one it has checked", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const root = join(home, "Library", "Application Support", "Claude", "claude-code");
  const tool = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    return join(dir, "claude");
  };
  const copy = (version: string, checked: boolean) => {
    const command = tool(join(root, version, "abc", "claude.app", "Contents", "MacOS"));
    if (checked) writeFileSync(join(root, version, "abc", ".verified"), "");
    return command;
  };
  assert.equal(findClaude(undefined, home, "/nowhere"), undefined);
  copy("2.1.99", true);
  const newest = copy("2.1.354", true);
  copy("2.1.355", false);
  writeFileSync(join(root, "predownload-version"), "2.1.355");
  assert.equal(findClaude(undefined, home, "/nowhere"), newest);
  assert.equal(findClaude("/missing/claude", home, "/nowhere"), undefined, "a path given is the one meant");
  assert.match(claudeSignIn(newest, home), /^run `"\$HOME\/Library\/.*claude" auth login` in a terminal$/, "no `claude` to type, and no home folder shown");

  const own = tool(join(home, ".local", "bin"));
  assert.equal(findClaude(undefined, home, "/nowhere"), own, "an install of one's own comes first");
});
