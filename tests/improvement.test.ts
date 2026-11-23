import assert from "node:assert/strict";
import { test } from "node:test";
import { improve } from "../src/simulation/improvement.js";
import { runSimulation, simulate } from "../src/simulation/collaboration.js";

test("recursive proposals resolve the scripted collaboration failures", () => {
  const result = runSimulation();
  assert.equal(result.baseline.score, 1);
  assert.equal(result.evaluation.score, 5);
  assert.equal(result.attempts.length, 4);
  assert.equal(result.stopped, "target");
  assert.ok(simulate(result.policy).every((scenario) => scenario.passed));
});

test("budget stops partial improvement without claiming success", () => {
  const result = runSimulation(2);
  assert.equal(result.stopped, "budget");
  assert.equal(result.evaluation.score, 3);
  assert.equal(result.attempts.length, 2);
});

test("regressions and ties are rejected and callbacks cannot mutate accepted state", () => {
  const inputs: number[] = [];
  const result = improve({
    initial: { value: 2 }, maxIterations: 3, targetScore: 10,
    evaluate: (policy) => ({ score: policy.value, failures: [] }),
    propose(policy, feedback, iteration) {
      inputs.push(policy.value);
      policy.value = 99;
      feedback.score = 99;
      return { value: [1, 2, 3][iteration - 1]! };
    },
  });
  assert.deepEqual(inputs, [2, 2, 2]);
  assert.deepEqual(result.attempts.map((attempt) => attempt.accepted), [false, false, true]);
  assert.equal(result.baseline.score, 2);
  assert.equal(result.policy.value, 3);
});

test("plateau, zero budget and an already achieved target terminate", () => {
  const options = { initial: 1, evaluate: (score: number) => ({ score, failures: [] }), propose: () => undefined, targetScore: 2 };
  assert.equal(improve({ ...options, maxIterations: 4 }).stopped, "plateau");
  assert.equal(improve({ ...options, maxIterations: 0 }).stopped, "budget");
  assert.equal(improve({ ...options, targetScore: 1, maxIterations: 4 }).stopped, "target");
  for (const maxIterations of [-1, 1.5, Infinity, 101]) assert.throws(() => improve({ ...options, maxIterations }));
  assert.throws(() => improve({ ...options, maxIterations: 1, evaluate: () => ({ score: NaN, failures: [] }) }));
});
