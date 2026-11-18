import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { CLAUDE_SDK_VERSION, claudeSdkInstalled, findClaude } from "../src/agents/claudeSdk.js";

test("the SDK installed at runtime is the version the code is checked against", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(pkg.devDependencies["@anthropic-ai/claude-agent-sdk"], CLAUDE_SDK_VERSION);
  assert.equal(pkg.dependencies?.["@anthropic-ai/claude-agent-sdk"], undefined, "not installed with AgentDock: it bundles a 330 MB Claude Code");
});

test("claude is found on PATH, or at the path given, and only if it can run", () => {
  const dir = mkdtempSync(join(tmpdir(), "bin-"));
  const claude = join(dir, "claude");
  const path = process.env.PATH;
  try {
    process.env.PATH = [join(dir, "missing"), dir].join(delimiter);
    assert.equal(findClaude(), undefined);
    writeFileSync(claude, "#!/bin/sh\n");
    assert.equal(findClaude(), undefined, "not executable");
    chmodSync(claude, 0o755);
    assert.equal(findClaude(), claude);
    assert.equal(findClaude(join(dir, "nope")), undefined, "a given path is the only place looked");
  } finally {
    process.env.PATH = path;
  }
  assert.equal(claudeSdkInstalled(mkdtempSync(join(tmpdir(), "home-"))), false);
});
