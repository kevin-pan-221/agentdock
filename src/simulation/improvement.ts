/** Offline search over coordination policies. No agent tools or external writes run here. */
export interface Diagnostic {
  reason: string;
  events?: string[];
}

export interface Evaluation {
  score: number;
  failures: string[];
  diagnostics?: Record<string, Diagnostic>;
}

export interface Attempt<T> {
  iteration: number;
  candidate: T;
  evaluation: Evaluation;
  accepted: boolean;
  rejectionReason?: "score" | "regression" | "cycle";
}

function canonicalKey(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalKey).join(",")}]`;
  const keys = Object.keys(val as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalKey((val as Record<string, unknown>)[k])}`).join(",")}}`;
}

/** Every proposal uses the last accepted policy; regressions never become the next baseline. */
export function improve<T>(options: {
  initial: T;
  evaluate: (candidate: T) => Evaluation;
  propose: (current: T, feedback: Evaluation, iteration: number, history: readonly Attempt<T>[]) => T | undefined;
  maxIterations: number;
  targetScore: number;
  preventRegression?: boolean;
}) {
  if (!Number.isInteger(options.maxIterations) || options.maxIterations < 0 || options.maxIterations > 100)
    throw new Error("maxIterations must be an integer between 0 and 100");
  if (!Number.isFinite(options.targetScore)) throw new Error("targetScore must be finite");
  const evaluate = (candidate: T) => {
    const result = options.evaluate(structuredClone(candidate));
    if (!Number.isFinite(result.score)) throw new Error("evaluation score must be finite");
    return structuredClone(result);
  };
  let current = structuredClone(options.initial);
  let evaluation = evaluate(current);
  const baseline = structuredClone(evaluation);
  const attempts: Attempt<T>[] = [];
  const visited = new Set<string>();
  let stopped: "target" | "plateau" | "budget" | "cycle" = "budget";

  for (let iteration = 1; iteration <= options.maxIterations; iteration++) {
    if (evaluation.score >= options.targetScore) break;
    const candidate = options.propose(structuredClone(current), structuredClone(evaluation), iteration, attempts);
    if (candidate === undefined) {
      stopped = "plateau";
      break;
    }
    const signature = canonicalKey(candidate);
    if (visited.has(signature)) {
      stopped = "cycle";
      break;
    }
    visited.add(signature);

    const result = evaluate(candidate);
    let accepted = result.score > evaluation.score;
    let rejectionReason: Attempt<T>["rejectionReason"];

    if (!accepted) {
      rejectionReason = "score";
    } else if (options.preventRegression) {
      const hasRegression = result.failures.some((failure) => !evaluation.failures.includes(failure));
      if (hasRegression) {
        accepted = false;
        rejectionReason = "regression";
      }
    }

    attempts.push({
      iteration,
      candidate: structuredClone(candidate),
      evaluation: result,
      accepted,
      ...(rejectionReason ? { rejectionReason } : {}),
    });

    if (accepted) {
      current = structuredClone(candidate);
      evaluation = result;
    }
  }
  if (evaluation.score >= options.targetScore) stopped = "target";
  return { baseline, policy: current, evaluation, attempts, stopped };
}
