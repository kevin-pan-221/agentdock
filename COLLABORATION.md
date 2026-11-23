# Bounded collaboration improvement experiment

Run `npm run simulate:collaboration` from a checkout. It prints a JSON trace and exits
successfully only when all five scripted scenarios pass. No Discord connection, model
credentials, git mutation, or GitHub access is needed.

The actors are a scripted lead and helper, not real LLM agents. The simulation covers
normal completion, duplicate task delivery, missing validation evidence, a reported
regression, and a repeated review chain. The policy starts with all review checks off
and a 25-handoff budget. A deterministic proposer uses the previous accepted policy's
failed scenarios to enable deduplication, require evidence, reject failed validation,
and reduce the experiment's handoff budget to four.

`src/simulation/improvement.ts` implements the reusable loop:

1. Evaluate the baseline on a fixed rubric.
2. Propose one candidate from the current policy and its feedback.
3. Evaluate the candidate using the same rubric.
4. Accept strictly higher scores; retain the previous policy for ties or regressions.
5. Repeat using the accepted policy, stopping at the target, no proposal (plateau), or
   the iteration budget. The budget must be an integer from zero to 100.

Inputs supplied to callbacks are cloned so a proposer cannot mutate the accepted
baseline. Each attempt records its policy, score, failures and acceptance decision.
The default run improves from one passing scenario to five in four attempts. The
simulation treats a capped chain as an aborted round and discards its provisional
results. This is a simulation rule, not production rollback of files or commits.

## What this proves

The loop can feed evaluation results into subsequent proposals, reject regressions,
and terminate with an auditable trace. Tests also exercise partial budgets, plateau,
invalid scores and mutation isolation. The production router and its 25-handoff cap
are unchanged. This does not prove better real agent performance: the proposer knows
the fixture failures, and the simulation does not execute the router, Git, or models.

## Next experiment

Use paired baseline/candidate runs through the actual router with fake hosts before
running paid models. Include cross-bot restart, duplicate Discord delivery, no-progress
handoffs, unavailable helpers and cancellation. Preserve the original requester and
apply each receiving owner's access rules. Add held-out tasks and report completion,
validation failures, handoffs, elapsed time, usage and human interventions; do not
promote a policy based only on the training fixtures above.

For a live collaboration, the lead assigns distinct tasks, names one integration
branch, pulls a helper's pushed branch, evaluates its evidence, integrates accepted
changes, runs the checks and produces one final report. New findings become issues
with reproduction, suggested improvement and acceptance checks. Proposals to improve
AgentDock remain reviewable changes: the experiment never edits its own runtime or
permissions, creates follow-on tasks, or deploys changes automatically.

## Live observation loop

Kevin's requested live exercise is tracked in `experiments/chat-loop-01.md`: agents
solve a small task, critique the actual visible coordination messages, change one
briefing rule and repeat for at most two rounds. Both reports were received and reviewed; the two-round exercise is complete. Thread context is partial, so this is not a complete transcript audit.


Peer review added per-scenario non-regression checks, structured failure diagnostics,
a cloned proposal history, and structural cycle detection (including the baseline).
Repeated candidates stop with `cycle`. `npm run check`, rather than tests alone, is
the acceptance command for contributed code. See the live record for observations
about overlapping assignments and the next bounded round.


The live exercise completed with a fully scoped round 2 report. The provisional
briefing convention is: assignment ID, explicit replacement when needed, bounded
deliverables, acceptance criteria, and one report to the lead followed by stopping.
The comparison is confounded by an easier second task and prior feedback; it does
not establish a general performance gain. Report-triggered monitoring worked; timed
silent-helper monitoring remains proposed in #19.
