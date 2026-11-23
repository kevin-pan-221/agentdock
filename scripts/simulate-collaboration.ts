import { runSimulation, simulate } from "../src/simulation/collaboration.js";

const result = runSimulation();
console.log(JSON.stringify({ kind: "scripted-offline-simulation", ...result, scenarios: simulate(result.policy) }, null, 2));
if (result.stopped !== "target") process.exitCode = 1;
