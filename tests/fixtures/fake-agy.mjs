// A stand-in for Google's `agy` CLI in print mode with --output-format stream-json.
// `agy models` lists models. A prompt containing "run" asks to run `ls -la`, which is refused
// unless --dangerously-skip-permissions is given; "edit" does the same for a file change, which
// --mode accept-edits also allows. FAKE_AGY_FAIL=1 exits with an error and no result.
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

if (args[0] === "models") {
  process.stdout.write("Fetching available models...\ngemini-flash\tGemini Flash\nclaude-opus\tClaude Opus (Thinking)\n");
  process.exit(0);
}
if (process.env.FAKE_AGY_FAIL) {
  process.stderr.write("You are not logged into Antigravity.\n");
  process.exit(1);
}

const prompt = flag("-p") ?? "";
const id = flag("--conversation") ?? "c1";
const skip = args.includes("--dangerously-skip-permissions");
const edits = skip || flag("--mode") === "accept-edits";
const step = (index, body) => send({ event: "step_update", step_update: { conversation_id: id, step_index: index, ...body } });
const say = (index, text) => step(index, { state: "ACTIVE", step_type: "agent_response", text_delta: text });

send({ event: "init", conversation_id: id, init: { cwd: process.cwd() } });
if (flag("--model")) say(0, `model=${flag("--model")} `);
const denied = [];
if (/run/.test(prompt)) {
  const tool = { name: "run_command", parameters: { CommandLine: "ls -la" } };
  step(1, { state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: tool });
  if (skip) step(1, { state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { ...tool, output: "ok" } });
  else {
    step(1, { state: "ERROR", step_type: "tool", tool_name: "run_command", tool_info: { ...tool, error: { type: "TOOL_ERROR", message: "permission check failed: user denied permission to run command" } } });
    denied.push({ action: "command", display_name: "RunCommand" });
  }
}
if (/edit/.test(prompt)) {
  const tool = { name: "write_file", parameters: { Path: "/w/notes.md" } };
  step(2, { state: "ACTIVE", step_type: "tool", tool_name: "write_file", tool_info: tool });
  // Real agy sometimes marks a refused step DONE and lists the refusal only in the result.
  if (!edits && process.env.FAKE_AGY_QUIET_REFUSAL) {
    step(2, { state: "DONE", step_type: "tool", tool_name: "write_file", tool_info: tool });
    denied.push({ action: "write_file", display_name: "WriteFile" });
  } else if (!edits) {
    step(2, { state: "ERROR", step_type: "tool", tool_name: "write_file", tool_info: { ...tool, error: { type: "TOOL_ERROR", message: "permission check failed for write_file" } } });
    denied.push({ action: "write_file", display_name: "WriteFile" });
  }
}
say(3, denied.length ? "blocked" : /approved/.test(prompt) ? "done" : "hello");
send({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: "", ...(denied.length ? { denied_actions: denied } : {}) } });
