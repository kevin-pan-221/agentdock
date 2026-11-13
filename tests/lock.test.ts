import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquireLock } from "../src/lock.js";

test("a second copy is refused while the first runs, and a stale lock is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const file = join(dir, "bot.pid");
  // The test runner's parent stands in for another running copy.
  writeFileSync(file, String(process.ppid));
  assert.throws(() => acquireLock(dir), /already running/);

  writeFileSync(file, "999999");
  const release = acquireLock(dir);
  release();
  assert.equal(existsSync(file), false);
});
