import { improve } from "./improvement.js";

export interface Policy {
  deduplicate: boolean;
  requireEvidence: boolean;
  reviewBeforeIntegrating: boolean;
  maxHandoffs: number;
}
interface Report { task: string; passed: boolean; evidence?: string }
interface Scenario {
  name: string;
  reports: Report[];
  expected: string[];
  maxAssignments: number;
}

// Scripted helper reports model duplicate delivery, missing evidence, failed checks and ping-pong.
// These are deterministic actors, not live LLMs or a claim about real agent performance.
const scenarios: Scenario[] = [
  { name: "normal", reports: [{ task: "fix", passed: true, evidence: "tests pass" }], expected: ["fix"], maxAssignments: 1 },
  { name: "duplicate", reports: Array.from({ length: 3 }, () => ({ task: "fix", passed: true, evidence: "tests pass" })), expected: ["fix"], maxAssignments: 1 },
  { name: "unverified", reports: [{ task: "fix", passed: true }], expected: [], maxAssignments: 1 },
  { name: "regression", reports: [{ task: "fix", passed: false, evidence: "tests fail" }], expected: [], maxAssignments: 1 },
  { name: "cycle", reports: Array.from({ length: 30 }, (_, i) => ({ task: `review-${i}`, passed: true, evidence: "reviewed" })), expected: [], maxAssignments: 4 },
];

export function simulate(policy: Policy) {
  return scenarios.map((scenario) => {
    const seen = new Set<string>();
    const integrated = new Set<string>();
    let assignments = 0;
    let capped = false;
    let failureReason: string | undefined;
    const events: string[] = [];
    for (const report of scenario.reports) {
      if (policy.deduplicate && seen.has(report.task)) {
        events.push(`skip duplicate ${report.task}`);
        continue;
      }
      if (assignments >= policy.maxHandoffs) {
        capped = true;
        events.push("handoff budget exhausted; return to lead");
        failureReason = "handoff budget exhausted";
        break;
      }
      seen.add(report.task);
      assignments++;
      events.push(`lead -> helper: ${report.task}`);
      if (policy.requireEvidence && !report.evidence) {
        events.push(`lead rejects ${report.task}: missing evidence`);
        if (!failureReason) failureReason = "missing evidence";
        continue;
      }
      if (policy.reviewBeforeIntegrating && !report.passed) {
        events.push(`lead rejects ${report.task}: failed validation`);
        if (!failureReason) failureReason = "failed validation";
        continue;
      }
      integrated.add(report.task);
    }
    // A runaway chain never produces an integrated result, even if intermediate reports pass.
    if (capped) integrated.clear();
    const assignmentOk = assignments <= scenario.maxAssignments;
    const integrationOk = JSON.stringify([...integrated].sort()) === JSON.stringify([...scenario.expected].sort());
    if (!assignmentOk && !failureReason) failureReason = `assignments exceeded (${assignments} > ${scenario.maxAssignments})`;
    if (!integrationOk && !failureReason) failureReason = "unexpected integration result";
    const passed = assignmentOk && integrationOk;
    return { scenario: scenario.name, passed, assignments, integrated: [...integrated], events, reason: failureReason };
  });
}

export function runSimulation(maxIterations = 8, options?: { preventRegression?: boolean }) {
  return improve<Policy>({
    initial: { deduplicate: false, requireEvidence: false, reviewBeforeIntegrating: false, maxHandoffs: 25 },
    maxIterations,
    preventRegression: options?.preventRegression ?? true,
    targetScore: scenarios.length,
    evaluate(policy) {
      const results = simulate(policy);
      const failures = results.filter((result) => !result.passed).map((result) => result.scenario);
      const diagnostics = Object.fromEntries(
        results.filter((result) => !result.passed).map((result) => [
          result.scenario,
          { reason: result.reason ?? "validation failed", events: result.events },
        ]),
      );
      return { score: results.filter((result) => result.passed).length, failures, diagnostics };
    },
    propose(policy, feedback) {
      if (feedback.failures.includes("duplicate")) return { ...policy, deduplicate: true };
      if (feedback.failures.includes("unverified")) return { ...policy, requireEvidence: true };
      if (feedback.failures.includes("regression")) return { ...policy, reviewBeforeIntegrating: true };
      if (feedback.failures.includes("cycle")) return { ...policy, maxHandoffs: 4 };
      return undefined;
    },
  });
}
