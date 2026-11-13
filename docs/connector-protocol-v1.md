# Owner connector protocol v1 (draft)

Companion to [ADR 0001](adr/0001-local-discord-agents.md). All normative behavior below is proposed application behavior, not a promise made by either provider.

## Transport, identity and privacy

Connector initiates WSS on port 443. Authenticate a short-lived connection credential bound to an enrolled device key; challenge-sign on reconnect and rotate credentials. TLS validation is mandatory. Service verifies the owner and device binding; connector independently enforces its locally configured owner ID, workspace aliases and permission policy. Single owner is the only allowed principal in v1. A compromised relay remains a risk; require local confirmation for enrollment, workspace changes and elevated execution, and keep the worker isolated from credential stores. Provider credentials enter only the trusted provider process through supported local authentication, never generic tool environments or protocol payloads.

Service stores routing, sanitized events, prompt metadata and Discord message IDs. Connector stores provider session IDs, request mappings, journal and deduplication records. Default content retention is 24 hours at the relay and 7 days locally; owner may shorten it. Provider history has separate local retention and deletion controls. No raw provider logs, environment dumps, auth file contents or hidden reasoning are forwarded. Tool output and repository text can contain secrets: filtering is defense-in-depth, not a guarantee; use private destinations and local output policy.

## Envelope

```json
{
  "v": 1,
  "type": "turn.start",
  "messageId": "uuid",
  "deviceId": "dev_uuid",
  "connectionEpoch": "uuid",
  "sessionId": "sess_uuid",
  "turnId": "turn_uuid",
  "seq": 42,
  "replyTo": null,
  "sentAt": "2026-11-12T12:00:00Z",
  "payload": {}
}
```

IDs are application IDs; provider IDs stay local. Session/turn fields are absent when inapplicable. Sequence is monotonically increasing per sender/device durable stream, independent of socket epoch. Validate discriminated payload schemas, reject unknown major versions and unknown commands, bound text length and use a 256 KiB maximum frame. No binary attachments in v1. UUIDs, timestamps and sequence values are not authorization credentials.

`hello` supplies connector build, protocol versions, adapter versions, schema hashes, capabilities and last acknowledged sequence. `welcome` chooses version, epoch and heartbeat interval. Initial heartbeat target is 15 seconds; three missed heartbeats mark the device offline. An online flag does not authorize a task. Duplicate active connections receive fencing epochs; the old connection cannot start work or resolve prompts.

## Commands and events

- `session.open {provider, workspaceAlias}` → `session.ready {capabilities, authState}`. Reject if auth, version or provider-permission qualification fails. `authState` is ready/required/expired/blocked, with a nonsecret reason code.
- `turn.start {text, idempotencyKey, policyRevision}` → `command.accepted`, then `turn.started`. Acceptance means durable dispatch, not provider completion. Local workspace resolution and ACL checks precede execution.
- `output.delta {itemId, offset, text}` and `output.final {itemId, text}`: offsets are UTF-8 byte positions; consumers deduplicate by sequence and replace with final content on reconciliation. `tool.status` exposes sanitized summaries only.
- `interaction.required {interactionId, kind, requestDigest, questions?, action?, choices, expiresAt}`: kind approval or clarification. Questions have stable IDs, text, options, multiSelect and allowFreeText. Action includes complete reviewable effect, workspace alias and allowed scope. Provider-native request data remains local.
- `interaction.reply {interactionId, requestDigest, decision?, answers?, actorId}`: decisions allowOnce/deny/cancel; answer map keyed by question ID. Service authenticates the Discord actor; connector verifies owner, current session/turn, digest, TTL, revision and pending status. Do not trust a client-supplied actor ID alone. Use authenticated relay claims and connector-bound interaction nonce.
- `interaction.resolved {interactionId, resolution}` removes controls. First valid reply wins atomically. Repeats return the recorded result; changed answers return conflict. No free-text message is interpreted as approval.
- `turn.cancel {reason}` → `command.accepted`, then `turn.terminal {status}` only after provider confirmation. Status is completed/failed/cancelled/unknown. A cancel receipt is not completion; late normal completion wins if it already occurred.
- `session.recover {lastSeenSeq}` → replay or `session.snapshot {state, pendingInteractions, output, replayFloor}`. Only include still-live provider prompts. `command.rejected {code, retryable}` covers unauthorized, offline, busy, stale, unsupported, auth_required, permission_blocked and invalid_payload.
- `ack {throughSeq}` acknowledges durable receipt, never execution. `ping`/`pong` detect liveness. `device.revoked` invalidates enrollment and initiates local cancellation.

## Lifecycle and failure rules

States: idle → starting → running ↔ awaiting_input → completed/failed/cancelled/unknown. Cancellation adds cancelling; crash/disconnect adds recovering. One turn may have multiple pending interactions; every interaction binds to its exact provider request and turn. Session is reusable after terminal state, but an unknown outcome requires explicit owner reconciliation before the next task.

Durably record command and idempotency key before dispatch. Duplicate start returns the original status and never launches another turn. Crash between provider submission and ID persistence yields unknown: inspect provider history, do not resend automatically. There is no exactly-once guarantee for external side effects. Retain deduplication tombstones for the session lifetime; expired sessions cannot accept old commands.

Default interaction TTL is ten minutes. Expiry denies approval or cancels a clarification/turn; never infer consent or an answer. Permission grants are one-shot, limited to the reviewed payload. Cancellation invalidates every interaction before calling the adapter. Late provider requests receive safe denial/cancellation. A 15-second cancellation watchdog terminates the owned worker if necessary and reports unknown when effects or descendants cannot be confirmed stopped.

During network loss, journal output locally; do not accept new work or resolve pending approvals. After a 45-second connection-loss grace period, request cancellation to limit unattended work. Bound journal to 50 MiB per device; on exhaustion cancel and mark any output gap rather than dropping approval/terminal events. Reconnect with exponential backoff and jitter. Replay only application events; never replay tool execution. On provider restart, invalidate old callback/RPC handles, recover persisted history and request a new owner turn. Live approvals cannot be resurrected from database rows alone.

## Provider-neutral adapter

```ts
type Capability = 'stream' | 'approval' | 'clarification' | 'cancel' | 'resume';
interface LocalAdapter {
  probe(): Promise<{
    provider: string; version: string; runtimeVersion: string;
    schemaHash?: string; capabilities: Capability[];
    auth: 'ready' | 'required' | 'expired' | 'blocked';
  }>;
  open(workspaceAlias: string): Promise<{ sessionId: string }>;
  start(sessionId: string, turnId: string, text: string): Promise<void>;
  events(sessionId: string): AsyncIterable<NormalizedEvent>;
  reply(interactionId: string, response: ValidatedResponse): Promise<void>;
  cancel(sessionId: string, turnId: string): Promise<void>; // request only
  recover(sessionId: string): Promise<RecoverySnapshot>;
  close(sessionId: string): Promise<void>;
}
```

NormalizedEvent uses the event payloads above; ValidatedResponse is approval decision or structured answers; RecoverySnapshot includes history, observed terminal status and live interactions only. Adapter methods never accept credentials from Discord. Local configuration selects approved authentication, executable and sandbox. The capability probe must reject a required missing capability before starting a task; do not silently degrade questions into automatic choices.

Provider-native translations and official sources live in ADR 0001. Keep raw provider schemas internal; validate native input/output against pinned generated Codex types or pinned Claude SDK types. Handle unknown notifications with local diagnostics, but reject unknown actionable requests. A provider error can produce a failed turn without making the device offline.

## Discord binding and acceptance criteria

Bind each conversation to guild/channel/thread plus owner, device and session. Prefer owner-only private threads or DMs; verify actual channel visibility before posting. Reject other users even if they administer the server. Buttons use opaque, expiring IDs mapped server-side, not encoded provider instructions. Recheck authorization for every button/modal action and after membership changes. Disable mentions in agent output. Coalesce partial output updates; paginate complete results and questions without losing IDs. If full approval detail cannot be shown privately, deny the action.

Required tests: duplicate/out-of-order frames; reconnect with replay and snapshot gaps; start/crash ambiguity; competing and expired interaction replies; owner ACL and device fencing; provider auth expiry; cancellation before/after completion; provider crash while awaiting input; recovery without reexecuting tools; malicious output and secret exposure; rate-limited Discord delivery. Verify each required capability against both pinned providers using permitted credentials. These are implementation acceptance criteria, not tests already run.
