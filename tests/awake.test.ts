import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { ChildProcess } from "node:child_process";
import { KeepAwake } from "../src/awake.js";

test("a Mac is kept awake while agents work, once, and let sleep when they stop", () => {
  const started: (EventEmitter & { killed: boolean })[] = [];
  const start = () => {
    const child = Object.assign(new EventEmitter(), { killed: false, kill: () => void (child.killed = true) });
    started.push(child);
    return child as unknown as ChildProcess;
  };
  const awake = new KeepAwake(start, "darwin");
  awake.set(true);
  awake.set(true);
  assert.equal(started.length, 1);
  awake.set(false);
  assert.equal(started[0]!.killed, true);
  awake.set(false);
  awake.set(true);
  assert.equal(started.length, 2);
  // The old one exiting late changes nothing; the running one ending by itself is started again.
  started[0]!.emit("exit");
  awake.set(true);
  assert.equal(started.length, 2);
  started[1]!.emit("exit");
  awake.set(true);
  assert.equal(started.length, 3);

  const linux = new KeepAwake(() => assert.fail("caffeinate is macOS only"), "linux");
  linux.set(true);
});
