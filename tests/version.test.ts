import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installedCommit } from "../src/version.js";

test("the running commit comes from npm's record of the install, as npx and global installs leave it", () => {
  const modules = join(mkdtempSync(join(tmpdir(), "agentdock-version-")), "node_modules");
  const root = join(modules, "agent-discord");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(modules, ".package-lock.json"),
    JSON.stringify({ packages: { "node_modules/agent-discord": { resolved: "git+ssh://git@github.com/kevin-pan-221/agentdock.git#399649ff774efc680cf7060220e93d00950e28c4" } } }),
  );
  assert.equal(installedCommit(root), "399649f");
  assert.equal(installedCommit(mkdtempSync(join(tmpdir(), "agentdock-version-"))), undefined, "not installed by npm and not a clone: unknown");
});
