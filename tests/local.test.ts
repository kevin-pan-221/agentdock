import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentRunner, TurnOptions } from "../src/agents/types.js";
import { LocalHost } from "../src/hosts/local.js";
import { Projects } from "../src/projects.js";

test("work that needs no directory runs in the scratch folder, made when first needed", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentdock-"));
  const scratch = join(home, "scratch");
  const cwds: string[] = [];
  const runner = { runTurn: async ({ cwd }: TurnOptions) => (cwds.push(cwd), { status: "completed" as const, sessionId: "s" }) } as unknown as AgentRunner;
  const host = new LocalHost({ codex: runner }, new Projects(join(home, "repos")), () => "full", scratch);
  const turn = { project: ".none", sessionId: null, prompt: "hi", signal: new AbortController().signal, handlers: {} } as never;
  assert.equal((await host.runTurn("codex", turn)).status, "completed");
  assert.deepEqual(cwds, [scratch]);
  assert.ok(existsSync(scratch));
});
