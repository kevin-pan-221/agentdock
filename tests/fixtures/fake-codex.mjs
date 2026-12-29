// A stand-in for `codex app-server`: one thread, one turn that asks for approval of `ls`.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let resumes = 0;
let settings = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: {} });
  else if (message.method === "thread/start") {
    const { sandbox, approvalPolicy } = message.params;
    if (sandbox !== "workspace-write" || approvalPolicy !== "on-request") settings = `sandbox=${sandbox} policy=${approvalPolicy} `;
    send({ id: message.id, result: { thread: { id: "t1" } } });
  }
  else if (message.method === "model/list")
    send({ id: message.id, result: { data: [
      { model: "gpt-6", displayName: "GPT-6", hidden: false, isDefault: true },
      { model: "gpt-6-internal", displayName: "Internal", hidden: true, isDefault: false },
    ] } });
  else if (message.method === "config/read") {
    const model = process.env.FAKE_CODEX_MODEL;
    send(model === "error" ? { id: message.id, error: { code: -1, message: "unknown method" } } : { id: message.id, result: { config: { model: model ?? null } } });
  }
  else if (message.method === "account/rateLimits/read")
    send({ id: message.id, result: { rateLimits: {
      planType: "plus",
      primary: { usedPercent: 42.5, windowDurationMins: 300, resetsAt: 1900000000 },
      secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: null },
    } } });
  else if (message.method === "thread/resume") {
    resumes++;
    send({ id: message.id, error: { code: -1, message: "no such thread" } });
  }
  else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "u1" } } });
    const [, failure] = message.params.input[0].text.split("fail: ");
    if (failure) return send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "failed", error: { message: failure } } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "t1", delta: `resumes=${resumes} ${settings}` } });
    if (message.params.model) send({ method: "item/agentMessage/delta", params: { threadId: "t1", delta: `model=${message.params.model} ` } });
    send({ method: "item/started", params: { threadId: "t1", item: { type: "commandExecution", id: "c1", command: "ls" } } });
    send({ id: 100, method: "item/commandExecution/requestApproval", params: { threadId: "t1", command: "ls", reason: "look" } });
  } else if (message.id === 100) {
    send({ method: "item/agentMessage/delta", params: { threadId: "t1", delta: `decision=${message.result.decision}` } });
    // A browser screenshot, then a picture from a tool that isn't a browser.
    for (const [server, tool] of [["playwright", "browser_take_screenshot"], ["figma", "get_image"]])
      send({ method: "item/completed", params: { threadId: "t1", item: { type: "mcpToolCall", id: tool, server, tool, status: "completed", result: { content: [{ type: "image", data: "c2NyZWVu", mimeType: "image/png" }, { type: "text", text: "ok" }] } } } });
    send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed", error: null } } });
  }
});
