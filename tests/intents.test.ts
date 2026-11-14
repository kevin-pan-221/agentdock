import assert from "node:assert/strict";
import { test } from "node:test";
import { parseIntent } from "../src/intents.js";

test("short control phrases are recognized", () => {
  for (const text of ["stop", "Stop!", "cancel", "never mind", "stop working"]) assert.deepEqual(parseIntent(text), { kind: "stop" }, text);
  for (const text of ["status", "what are you doing?", "What are you working on", "how's it going", "are you done yet?"])
    assert.deepEqual(parseIntent(text), { kind: "status" }, text);
  assert.deepEqual(parseIntent("work in shieldy"), { kind: "switch", directory: "shieldy" });
  assert.deepEqual(parseIntent("switch to the `web-app` repo instead"), { kind: "switch", directory: "web-app" });
  assert.deepEqual(parseIntent("move into api"), { kind: "switch", directory: "api" });
  assert.deepEqual(parseIntent("switch directory"), { kind: "switch" });
  assert.deepEqual(parseIntent("which folder are you in?"), { kind: "switch" });
  assert.deepEqual(parseIntent("new directory distroblog-v2"), { kind: "create", directory: "distroblog-v2" });
  assert.deepEqual(parseIntent("create a new folder called my_app"), { kind: "create", directory: "my_app" });
});

test("anything longer goes to the agent", () => {
  for (const text of [
    "stop using tabs and fix the lint",
    "what's the status of the build pipeline config in ci.yml?",
    "work in shieldy and add a login page",
    "create a directory structure for the components",
    "fix the login bug",
  ])
    assert.equal(parseIntent(text), undefined, text);
});
