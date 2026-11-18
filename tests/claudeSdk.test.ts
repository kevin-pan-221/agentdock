import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLAUDE_SDK_VERSION, claudeSdkInstalled } from "../src/agents/claudeSdk.js";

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
