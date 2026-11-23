# Live chat improvement experiment: chat-loop-01

Status: infrastructure report received and reviewed; pseudo-task result still absent.
Round 2 will test a single active assignment with explicit acceptance criteria.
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

Helper report received: branch `antigravity/recursive-improvement-loop`, commit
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

Helper report and comparative result: pending. Stop after this round. No further
implementation or retrospective rounds are authorized by this experiment protocol.
