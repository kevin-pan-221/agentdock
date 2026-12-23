// A stand-in for Antigravity's ACP runtime. FAKE_SIGNED_OUT=1 makes it ask for a Google sign-in;
// FAKE_STALL=1 never opens a session.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } });
let promptId;
let model;
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: 1, authMethods: [{ id: "oauth-personal" }] } });
  else if (message.method === "authenticate") {
    if (process.env.FAKE_SIGNED_OUT) process.stderr.write("Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?x=1\n");
    else send({ id: message.id, result: {} });
  } else if (message.method === "session/resume") send({ id: message.id, error: { code: -32002, message: "no such session" } });
  // FAKE_STALL=1: opening a session never answers, as a stuck runtime would.
  else if (message.method === "session/new" && process.env.FAKE_STALL) process.stderr.write("still loading the model\n");
  else if (message.method === "session/new" && process.env.FAKE_LEGACY_MODELS)
    send({ id: message.id, result: { sessionId: "s1", models: { currentModelId: "flash-high", availableModels: [
      { modelId: "flash-high", name: "Flash (High)" },
      { modelId: "flash-low", name: "Flash (Low)" },
    ] } } });
  else if (message.method === "session/new")
    send({ id: message.id, result: { sessionId: "s1", configOptions: [{ id: "model", type: "select", currentValue: "gemini-3-pro", options: [
      { value: "gemini-3-pro", name: "Gemini 3 Pro" },
      { name: "Others", options: [{ value: "claude-opus", name: "Claude Opus" }] },
    ] }] } });
  else if (message.method === "session/set_config_option") {
    model = message.params.value;
    send({ id: message.id, result: {} });
  }
  else if (message.method === "session/prompt") {
    promptId = message.id;
    update("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: model ? `[${model}] Looking.` : "Looking." } });
    update("s1", { sessionUpdate: "tool_call", toolCallId: "t1", title: "Run ls", kind: "execute" });
    update("s1", { sessionUpdate: "tool_call", toolCallId: "t2", title: "Running view_file", kind: "read", locations: [{ path: "/work/game/src/a.ts" }] });
    send({
      id: 900,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "ls -la", kind: "execute", rawInput: { CommandLine: "ls -la" } },
        options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      },
    });
  } else if (message.id === 900) {
    update("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `picked=${message.result.outcome.optionId}` } });
    send({ id: promptId, result: { stopReason: "end_turn" } });
  }
});
