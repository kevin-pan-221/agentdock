// A stand-in for `codex app-server`: one thread, one turn that asks for approval of `ls`.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: {} });
  else if (message.method === "thread/start") send({ id: message.id, result: { thread: { id: "t1" } } });
  else if (message.method === "thread/resume") send({ id: message.id, error: { code: -1, message: "no such thread" } });
  else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "u1" } } });
    send({ method: "item/started", params: { threadId: "t1", item: { type: "commandExecution", id: "c1", command: "ls" } } });
    send({ id: 100, method: "item/commandExecution/requestApproval", params: { threadId: "t1", command: "ls", reason: "look" } });
  } else if (message.id === 100) {
    send({ method: "item/agentMessage/delta", params: { threadId: "t1", delta: `decision=${message.result.decision}` } });
    send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed", error: null } } });
  }
});
