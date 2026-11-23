# Live chat improvement experiment: chat-loop-01

Status: complete. Both live pseudo-task reports were reviewed; no further rounds
are scheduled. Checkpoints were triggered by reports, not a timer.
Integration branch: `codex/recursive-improvement-loop`.

## Purpose

Complete a small task together, inspect the messages used to coordinate it, change
one coordination rule, and repeat. Observations must refer to actual visible messages.
This experiment is separate from the deterministic offline simulation.

## Fixed task rubric

Pseudo task: define how to derive a task's displayed status from events containing
`taskId`, `sequence`, and `status`. Initial proposal: use the latest received event.

A successful result must:
- Handle delayed events without reverting to an older state.
- Make identical duplicate deliveries idempotent.
- Keep different tasks independent.
- State how conflicting events with the same sequence are handled.

Lead's initial checks: receiving task A sequence 2 (done), then sequence 1 (working)
should leave A done. Repeating sequence 2 should leave the result unchanged. Task B's
events should not change A. Equal-sequence events with different statuses require an
explicit conflict rule rather than silently trusting delivery order.

These are expected properties, not observed helper answers or completed tests.

## Procedure and bounds

1. Lead supplies the deliberately incomplete rule; helper finds a counterexample and
   proposes a correction. Helper also inspects the visible collaboration messages.
2. Lead compares the report to the fixed rubric and records shortcomings with evidence.
3. Lead changes exactly one briefing/coordination rule based on a real observation,
   then delegates a second, comparable task with the same rubric.
4. Compare both rounds. Stop after two rounds, or earlier if a participant is
   unavailable. Record incomplete work honestly. Open or update actionable issues.

For each round record: task correctness (0–4 rubric items), clarification requests,
repeated assignments, report completeness, and number of assignment/report messages.
Do not infer elapsed time, token cost, unseen messages, or success from silence.

## Visible evidence so far

- The first implementation supplied an offline scripted simulation. Kevin then asked
  for agents to work on a pseudo task and observe their own chats. Observation:
  the earlier deliverable did not capture the intended live collaboration experiment.
- The earlier lead requested review of PR #17 before receiving a visible response to
  its first review brief. No helper response is present in this agent's current context;
  this does not establish whether the helper ran or what it saw.
- The new round 1 brief names an experiment, round, task, requested report, return
  destination, and an integration branch. Its effectiveness is not yet measured.

Candidate coordination improvement to assess: include an experiment/round identifier,
acceptance rubric and a single explicit report destination in each assignment.
No improvement claim is justified until a report and comparison exist.

## Observation limits

AgentDock injects thread context when an agent is invoked (`Router.withContext`),
limited to 50 messages and 12,000 characters and filtered since the session's last
seen message. This is a partial view, not a full transcript. This experiment records
only messages visible to the participants; missing messages remain unknown. Do not
read tokens or use private Discord APIs to reconstruct a transcript.

## Round 1

Assignment: the lead asked the helper to challenge the latest-received-event rule,
return a corrected rule and cite one coordination problem from visible messages.

Initial checkpoint (before the delayed pseudo-task answer): branch `antigravity/recursive-improvement-loop`, commit
`3949c92`, implementing cycle detection, diagnostics and per-scenario regression
checks. It reports 190 passing tests. It does not address the status-rule pseudo task
or cite chat observations. This matches an earlier assignment; delivery ordering and
the helper's visible context are unknown, so this is not attributed to helper intent.

Lead judgment:
- Useful: pushed branch, specific files, actionable findings and test command.
- Useful: report mention invoked the lead without another human prompt.
- Problem: several lead briefs overlapped without an explicit replacement ID. The
  visible response answered the infrastructure brief while the pseudo task remained open.
- Problem: `npm test` alone missed five TypeScript errors detected by `npm run check`.
- Review fixes: clone proposer history, seed cycle detection with the initial policy,
  use structural equality for structured-clone values, and fix the test types.
- Task rubric score: unscored, because no pseudo-task answer was supplied. This is
  not evidence that the helper attempted and failed its four correctness cases.

No timing, token, complete-message-count or independent-writer claims were verified.

## Round 2

Changed coordination rule: one active assignment, explicitly replacing earlier
briefs, with the task ID and acceptance criteria repeated in the assignment.

Next assignment: `chat-loop-01/r2`. Review a task-status reducer rule: keep the greatest
sequence per task; identical duplicates are no-ops; equal-sequence conflicting statuses
become an explicit conflict requiring resolution. Check delayed events, duplicates,
independent tasks and equal-sequence conflicts; provide one concrete event trace for
each. Include one observation comparing this brief with earlier visible briefs.

Helper report received and accepted; see final evaluation below. The experiment
stops after this round. No third round is scheduled.


## Delayed round 1 report and checkpoint

A subsequent combined report contained the earlier infrastructure issue suggestions,
a request to merge the already-integrated branch, a visible directory-lock notice,
and the round 1 pseudo-task answer. This corrects the earlier absence of a result;
it does not establish message delivery order or the helper's complete context.

Rubric judgment: three criteria clearly satisfied; conflict handling partial (3/4
under a requirement for one selected policy). The answer correctly rejected lower
sequences, made identical duplicates no-ops and partitioned state by task ID. For
equal-sequence conflicts it offered terminal precedence or an invariant error with
first-arrival preservation without selecting a rule. Terminal precedence alone does
not order conflicting terminal statuses. First-arrival preservation is reproducible
for one arrival trace but is not independent of arrival order.

The visible checkpoint heading contained no specific cited chat observation. The
report's request for a round 2 brief was stale: r2 had already been assigned. The lead
will not repeat that assignment or start a third round in response to this report.

Interaction observations:
- Good: concrete event counterexamples made the rule's defect easy to evaluate.
- Good: reporting invoked the lead and allowed an actual retrospective checkpoint.
- Bad: mixed infrastructure, experiment and status content made assignment matching
  difficult. Repeated requests could trigger duplicate merges or assignments without
  lead checks. No duplicate merge or r2 assignment was performed.
- Unknown: whether the directory-lock notice delayed this task or whether the helper
  saw the newer brief. No causal or timing claim is supported by the available context.

Backlog disposition: worktree isolation and structured validation evidence become
scoped issues. Adaptive budgets overlap #16; retain an absolute cap and require
measured progress before considering an adaptive policy, rather than replacing the
cap based on a single simulated result. The helper's branch was already integrated
in `782c259`; reviewed validation passed lint, typecheck and all 193 tests.


## Round 2 evaluation and closeout

The returned report explicitly identified `chat-loop-01/r2` and supplied all four
requested traces, with no new implementation or branch proposal:

- Delayed delivery: A sequence 2 completed followed by sequence 1 running retains
  sequence 2 completed. Pass.
- Duplicate: repeated A sequence 1 running is a no-op. Pass at the rule/trace level;
  no executable reducer or side-effect test was performed.
- Independence: A sequence 1 running and B sequence 1 failed remain separate. Pass.
- Conflict: A sequence 2 completed followed by A sequence 2 failed exposes an explicit
  conflict with both statuses. Pass for the requested trace; conflict persistence,
  repeated events after conflict and later resolution were outside this pseudo task.

Score: 4/4 criteria satisfied at the proposed-rule/trace level. This is a manual
assessment, not execution evidence. Conflict values should be treated as an unordered
set if an implementation later needs arrival-order-independent serialization.

The helper explicitly identified replacement semantics, bounded scope (no code,
four traces, one observation), and an explicit return-and-stop instruction as clearer
than previous briefs. This is participant feedback, not independent causal evidence.

Comparison:
- Round 1: three clearly satisfied task criteria; conflict handling partial. A delayed
  combined report mixed older assignments with experiment work; no concrete chat
  observation appeared beneath its checkpoint heading.
- Round 2: four task criteria satisfied, one relevant clarity observation, and an
  explicit assignment ID matching the open task. No clarification request or fresh
  unrelated assignment appeared in this report.
- Both rounds produced concrete reasoning that the lead could review. Reports
  successfully re-invoked the lead for monitoring without another human prompt.
- The lead's overlapping briefs contributed to unclear task state in round 1.
  The replacement brief was a practical improvement for this exercise.

Limits: round 2 supplied the corrected rule and built on round 1 feedback. It was
therefore easier and was not a controlled A/B comparison. Replacement wording, scope
and acceptance criteria also changed together, so their individual effects cannot be
separated. The fixed rubric's conflict item did not explicitly demand one selected
policy; the conservative round 1 score should be read with that ambiguity in mind.
There is no defensible measurement of elapsed time, usage, complete message counts
or a general performance improvement. Full transcript access was unavailable.

Outcome: completed the live assign -> report -> observe -> revise -> repeat loop
in this thread. Adopt one active assignment ID, explicit replacement semantics,
bounded deliverables and report-to-lead stopping instructions as a provisional
briefing convention. Do not create further tasks just to acknowledge completion.
This demonstrated report-triggered check-ins; silent-helper monitoring still needs
#19 and was not scheduled or implemented.

Tracking: #15 actual-router/held-out evaluation; #16 durable budgets; #19 timed
observer checkpoints; #20 assignment lifecycle; #21 worktree isolation; #22 scoped
validation evidence. Code and records land together in PR #17 on
`codex/recursive-improvement-loop`. No production router behavior changed.
