import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findCommand, resolveCommand } from "../src/agents/locate.js";

function tool(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

test("a CLI installed under another nvm Node version is found, PATH first, newest version next", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const old = tool(join(home, ".nvm", "versions", "node", "v9.0.0", "bin"), "claude");
  assert.equal(findCommand("claude", home, "/nowhere"), old);
  const newer = tool(join(home, ".nvm", "versions", "node", "v22.16.0", "bin"), "claude");
  assert.equal(findCommand("claude", home, "/nowhere"), newer, "v22 sorts after v9 as a number");
  const onPath = tool(join(home, "bin"), "claude");
  assert.equal(findCommand("claude", home, join(home, "bin")), onPath);
  assert.equal(findCommand("codex", home, "/nowhere"), undefined);
});

test("a configured path is used as given; a bare name is searched for", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const codex = tool(join(home, ".local", "bin"), "codex");
  assert.equal(resolveCommand(undefined, "codex", home, ""), codex);
  assert.equal(resolveCommand("codex", "codex", home, ""), codex);
  assert.equal(resolveCommand(codex, "codex", home, ""), codex);
  assert.equal(resolveCommand(join(home, "missing", "codex"), "codex", home, ""), undefined, "a given path is the only place looked");
});
