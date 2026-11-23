import assert from "node:assert/strict";
import { test } from "node:test";
import { improve, type Evaluation } from "../src/simulation/improvement.js";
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
      return { value: [1, 2, 3][iteration - 1]!, attempt: iteration };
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

test("cycle detection prevents infinite candidate re-evaluation and terminates cleanly", () => {
  const proposals = [{ v: 1 }, { v: 2 }, { v: 1 }];
  const result = improve({
    initial: { v: 0 },
    maxIterations: 10,
    targetScore: 5,
    evaluate: (candidate) => ({ score: candidate.v, failures: [] }),
    propose: (_curr, _fb, iter) => proposals[iter - 1],
  });
  // Iter 1 tries v:1 (accepted, score 1), iter 2 tries v:2 (accepted, score 2), iter 3 tries v:1 again (cycle detected)
  assert.equal(result.stopped, "cycle");
  assert.equal(result.attempts.length, 2);
  assert.equal(result.policy.v, 2);
});

test("preventRegression rejects candidates with higher raw score that regress on previously passing tasks", () => {
  // Baseline passes task-A, fails task-B (score 1)
  const candidateRegressed = {
    initial: { mode: "baseline" },
    maxIterations: 3,
    targetScore: 5,
    preventRegression: true,
    evaluate(p: { mode: string }) {
      if (p.mode === "baseline") return { score: 1, failures: ["task-B"] };
      if (p.mode === "proposal") return { score: 2, failures: ["task-A"] }; // Higher score, but regresses on task-A!
      return { score: 3, failures: [] };
    },
    propose: (_curr: { mode: string }, _fb: Evaluation, iter: number) => (iter === 1 ? { mode: "proposal" } : undefined),
  };

  const strictResult = improve(candidateRegressed);
  assert.equal(strictResult.attempts[0]?.accepted, false);
  assert.equal(strictResult.attempts[0]?.rejectionReason, "regression");
  assert.equal(strictResult.policy.mode, "baseline");

  // Without preventRegression, the regression is blindly accepted for higher raw score
  const lenientResult = improve({ ...candidateRegressed, preventRegression: false });
  assert.equal(lenientResult.attempts[0]?.accepted, true);
  assert.equal(lenientResult.policy.mode, "proposal");
});

test("diagnostics trace failure reasons and propose receives attempt history", () => {
  let sawHistoryLength = 0;
  const result = improve({
    initial: { val: 0 },
    maxIterations: 3,
    targetScore: 2,
    evaluate: (candidate): Evaluation => ({
      score: candidate.val,
      failures: candidate.val === 0 ? ["task-A"] : [],
      diagnostics: candidate.val === 0 ? { "task-A": { reason: "missing evidence" } } : {},
    }),
    propose(_current, feedback, iter, history) {
      sawHistoryLength = history.length;
      if (iter === 1) {
        assert.equal(feedback.diagnostics?.["task-A"]?.reason, "missing evidence");
      }
      return { val: iter };
    },
  });
  assert.equal(sawHistoryLength, 1);
  assert.equal(result.stopped, "target");
  assert.equal(result.baseline.diagnostics?.["task-A"]?.reason, "missing evidence");
});


test("the initial state is already visited and object key order is irrelevant", () => {
  let evaluations = 0;
  const result = improve({
    initial: { a: 1, b: 2 }, maxIterations: 3, targetScore: 10,
    evaluate() { evaluations++; return { score: 0, failures: [] }; },
    propose: () => ({ b: 2, a: 1 }),
  });
  assert.equal(result.stopped, "cycle");
  assert.equal(evaluations, 1);
});

test("cycle detection distinguishes structured clone values beyond JSON objects", () => {
  const result = improve({
    initial: new Map([["score", 0n]]), maxIterations: 3, targetScore: 2,
    evaluate: (candidate) => ({ score: Number(candidate.get("score")), failures: [] }),
    propose: (_current, _feedback, iteration) => new Map([["score", BigInt(iteration)]]),
  });
  assert.equal(result.stopped, "target");
  assert.equal(result.attempts.length, 2);
});

test("proposers cannot rewrite accepted evaluations through attempt history", () => {
  const result = improve({
    initial: 0, maxIterations: 2, targetScore: 10,
    evaluate: (score) => ({ score, failures: [] }),
    propose(_current, _feedback, iteration, history) {
      if (history[0]) history[0].evaluation.score = -100;
      return iteration;
    },
  });
  assert.equal(result.attempts[0]?.evaluation.score, 1);
  assert.equal(result.evaluation.score, 2);
});
