# Live observation experiment: chat-loop-02

Status: design-review round closed with unresolved requirements. Two report fragments
were received in separate lead invocations; full-report completeness remains unknown.
No replacement assignment, timer or implementation has been created.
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
send a second assignment while this report is pending. A first helper message has now arrived; no end marker or timing
measurement is available. Thread context remains partial.

## Review checkpoint

Received report: `chat-loop-02/r1` with durable checkpoint rows, pending/fired/cancelled
states, an in-memory due timer and a conditional atomic update against a proposed
logical tasks table. Only the first race case is visible. Do not treat missing sections
as omitted work until delivery completion is known.

Predeclared rubric assessment of this received portion:
1. Silent helper: partial. A due timer exists, but helper completion versus logical task
   completion is ambiguous, and there is no task/revision lifecycle definition.
2. Terminal task first: satisfied at the proposed transaction/trace level. The conditional
   claim prevents dispatch when task completion commits first. Completion must cancel
   pending checkpoints in the same transaction, including when no turn is active.
3. Race: partial. Claim-first then immediate post is described, but cancellation between
   claim and observer execution is not addressed. Already-posted text cannot be retracted
   by aborting a future turn.
4. Duplicate/stale events: partial. A pending-only conditional update should reject a
   duplicate claim, but there is no revision fence or duplicate/stale trace in this message.
5. Restart/crash: unresolved. SQLite storage is proposed; startup reconciliation and the
   claimed-before-post crash window are not visible in the received portion.
6. Permission/bounds integration: unresolved; not included in the helper's original scope.

Good interaction: matching assignment ID and a concrete atomic race trace make this
report reviewable. Limitation: absence of a completion marker makes a partial message
hard to distinguish from an incomplete answer. This is not evidence of helper refusal.
Do not send a replacement task or rerun the original work in response.

Additional integration finding: Store currently drops a legacy table named `tasks` at
startup. The proposal's query against `tasks` requires a new versioned lifecycle table
or removal/migration of that cleanup first. The SQL is a design sketch, not runnable
against current storage. Use `collaboration_tasks` or another explicit non-legacy name.

Lead's provisional completion of the design (not implemented):
- Persist logical task/revision, requester, receiving agent, checkpoint ID, due time and
  checkpoint state separately from provider sessions. A helper report need not finish
  the entire collaboration task.
- Atomically claim only an active matching task revision at/after due time. Deduplicate
  by checkpoint ID; recheck task state and permissions before starting an observer turn.
- Authorized stop terminates the logical task, cancels pending checkpoints and aborts a
  claimed observer where possible, including when no ordinary turn is active.
- For the first implementation, prefer at-most-one dispatch attempt: durably claim before
  enqueueing. After an uncertain crash, expose claimed delivery as uncertain and do not
  automatically retry. This can lose a check-in but avoids pretending that SQLite and
  Discord share an exactly-once transaction. Any reliable retry design needs additional
  downstream idempotency/reconciliation.
- On restart, reconcile overdue pending rows only for active matching revisions under
  current permissions. Interrupted task policy must be explicit; never infer active
  collaboration from an interrupted provider session. Do not revive terminal tasks.
- One observer is allowed for this assignment; its output cannot reschedule itself.

Transport inspection: `restOfReply` waits four seconds, then fetches at most 20 later
messages from the same bot. Long replies can be streamed in separate messages.
There is no explicit report-end boundary in that function. This is a plausible partial
handoff risk, not a demonstrated cause for this particular message. A controlled
split-message test is needed before changing the transport.

Decision: retain the useful transactional claim idea; do not promote this partial
proposal to production. Record constraints in #19 and report-boundary concerns in #22.
Full-report completion and any further comparison remain unknown. No extra round is
started and no timed check-in is claimed.


## Follow-on fragment and final review decision

A later invocation supplied section 3, the handoff observation, and a request for the
lead to decide whether verification or implementation should follow. It did not
supply the duplicate-delivery and restart traces in this lead's visible context.
This establishes fragmented receipt across invocations, not why the fragments split
or whether other sections were generated/delivered elsewhere.

Participant observation: the helper found the explicit replacement ID, enumerated
failure modes, no-code scope and return/stop instruction clear. This adds relevant
qualitative feedback. It does not establish that the complete deliverable arrived.

Interaction judgment:
- Good: task ID remained consistent across received fragments; helper stayed within
  design-only scope and supplied a concrete race trace and specific clarity feedback.
- Bad: each fragment invoked review before report completeness could be established.
  The lead had to preserve partial state rather than score one complete submission.
- Lead improvement: label partial receipt and unresolved cases, correlate later pieces
  to the same assignment, and avoid duplicate assignments or concluding missing work
  is a helper failure.
- Product improvement: a report ID, ordered fragments and explicit final boundary
  should distinguish a completed report from streamed chat. Require bounded waiting
  and a visible incomplete state; never wait indefinitely for a missing final marker.

Decision: no live observer implementation is accepted from this design review. Keep
#19 open. Completion/cancellation after claim, logical task revisions, duplicate/stale
checkpoints, restart reconciliation and current-owner access need verification before
runtime wiring. The lead's provisional design above is guidance, not validated code.
Record fragment handling under #22 before treating machine-readable pass/status
markers as complete evidence.

This bounded review round ends here; no second verification assignment was sent and
no new observation loop was scheduled. Another report fragment can update this same
record without reopening or duplicating the task. Further implementation should use
these acceptance cases rather than repeat the original broad design assignment.
