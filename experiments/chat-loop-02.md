# Live observation experiment: chat-loop-02

Status: first assignment issued; helper report pending.
Integration branch: `codex/recursive-improvement-loop`.
Related backlog: #19 (observer checkpoints), #20 (assignment lifecycle).

Kevin requested continuation after the previous two-round experiment. This is one
new bounded design/review round, not a scheduled timer or production change.

## Active assignment

ID: `chat-loop-02/r1`, explicitly replacing earlier briefs.
Helper: independently propose a one-shot delayed observer for an AgentDock task,
including silent helpers, completion/cancellation races, duplicate timer delivery,
restart behavior and one handoff observation. No code changes; one report then stop.
Lead: inspect lifecycle constraints and record acceptance cases before receiving
that proposal, then compare it with those cases and review the actual interaction.

The assignment text supplied requirements but did not supply a solution. Unlike the
previous experiment's second round, the helper must construct the design itself.
There is no controlled baseline or claim that this proves general improvement.

## Lead's independent review

Observed in current code:
- `Session` is per agent/thread and stores a provider session ID and current status;
  it has no logical collaboration task ID, revision, checkpoint ID or due time.
- `Router.stop` aborts active turns it is authorized to stop. A future observer could
  be pending when no agent turn is active; cancelling only active turns would miss it.
- On bot startup, interrupted sessions are marked stopped and the thread is asked to
  mention the bot to continue. Restart does not automatically resume an agent turn.

Implication: a completed lead *turn* is not a completed collaboration *task*. The
lead can finish assigning work while a helper is still outstanding. Binding observer
cancellation to the lead's `completed` turn would disable the very silent-helper
check-in Kevin requested. Use an explicit logical task lifecycle before dispatch.

## Acceptance cases fixed before helper report

1. Silent helper: task T/revision 1 remains active through due time. One checkpoint
   becomes eligible even if the lead's assignment turn has already completed.
2. Terminal task first: T is completed or cancelled before the checkpoint claims it.
   A due event creates no observer turn, including when no agent was active at stop.
3. Race: completion/cancellation and timer eligibility have an explicit ordering or
   atomic claim. If completion wins, no dispatch; if dispatch wins, subsequent stop
   must abort or suppress the observer's pending execution as far as possible. Do
   not promise to retract an already-posted message.
4. Duplicate/stale event: repeated delivery of checkpoint C for T/revision 1 does not
   create another observer turn. A replacement T/revision 2 is not awakened by C.
5. Restart/crash: specify durable state, overdue behavior, and the crash window between
   claiming a checkpoint and sending/starting an observer. Do not claim exactly-once
   external effects from a local transaction alone.
6. Permissions and bounds: recheck the original requester's current access, receiving
   owner's cap and whether the agent remains enabled. One checkpoint cannot create
   an unlimited chain of subsequent checkpoints.

Each item will be marked satisfied, partial, absent or unresolved. These requirements
are a review rubric, not executable tests or implemented behavior. Cases 1–5 follow
from the helper assignment; case 6 is additional integration review, so it must not
be used to call the helper noncompliant with an unstated requirement.

## Interaction observations

The brief used one ID, explicit replacement, distinct lead/helper roles and a defined
report/stopping condition. Unlike the earlier overlapping briefs, the lead will not
send a second assignment while this report is pending. No helper response or timing
measurement has been observed yet. Thread context remains partial.

## Review checkpoint

Helper report: pending.
Rubric evaluation: pending.
Observed strengths/problems of the exchange: pending report.
Decision and next step: pending. Do not automatically start another round.
