# Live chat improvement experiment: chat-loop-01

Status: round 1 assigned; helper report and round 2 pending.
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

Helper report: pending.
Lead judgment: pending.

## Round 2

Changed coordination rule: pending round 1 evidence.
Assignment, helper report and comparative result: pending.
