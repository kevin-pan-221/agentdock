# ADR 0001: Owner-only Discord orchestration through local connectors

Date: 2026-11-12. Status: superseded for v1 by [ADR 0002](0002-local-single-process.md); kept as the plan for a hosted, multi-machine version.

## Context and scope

Repository inspection found only README.md and assets/icon.svg, no implementation, dependency manifest, or AGENTS.md in the repository or checked ancestors. The README identifies a starter project. No existing application architecture must be preserved.

The owner's latest instruction selects local subscription login for an initial single-user tool in their own Discord server. Only the owner's Discord user ID may submit tasks, answer questions, approve operations, or read bot results. Server membership alone grants nothing. Shared teammate usage is out of scope for initial launch. Agent Director is not a product component, dependency, service, or integration; the workspace location does not change this.

## Decision

Build a Discord bot/control service plus an independently installed connector on each owner-controlled machine. The connector opens an outbound authenticated TLS WebSocket to the service; no inbound machine port is required. It launches Codex app-server over private stdio or a local Claude Agent SDK worker. Provider authentication, refresh tokens, API keys, provider session files, and tool execution remain on that machine. Only task input, filtered output, interaction requests, and status traverse the relay.

The service holds the Discord bot credential and connector identity records, never provider credentials. Local enrollment pairs a device public key with the owner's Discord identity using a short-lived, single-use code and explicit local confirmation. Device credentials are independent of provider credentials. Revoking a device disables dispatch immediately. Each session binds to one device, provider, workspace alias, and owner; there is no automatic cross-machine failover.

Use TypeScript for service and connector, a durable control-service database, and a local SQLite journal. Separate the Discord transport, connector protocol, and provider adapters. Run one active turn per session, with bounded per-device concurrency. A dedicated OS account and enforceable workspace sandbox constrain execution; a working directory alone is not a security boundary. The local owner configures workspace aliases and permissions. Remote requests cannot supply arbitrary filesystem paths, environment variables, executable names, or provider settings.

## Authentication decision and permission gates

**Requested initial route: owner-local subscription login. This is a product preference, not evidence of provider authorization. Do not silently substitute API billing.** Enrollment performs no provider OAuth flow in Discord and accepts no provider token. The owner authenticates using provider-supported local tooling. Report only authentication category and readiness, never account tokens or raw auth files.

Codex documents ChatGPT subscription login and API-key login for local use. Its guidance recommends API keys for programmatic workflows and warns against exposing execution publicly or to untrusted users. Local login is technically available; the fetched documentation does not explicitly authorize this custom Discord subscription-backed orchestration arrangement. **P1: Before production subscription use, establish applicable OpenAI permission for this owner-only integration; retain the official policy or written confirmation. Until then this route is blocked.** Enterprise access tokens are a distinct entitlement, not permission to pool personal subscriptions. [Codex authentication](https://learn.chatgpt.com/docs/auth)

Claude's SDK overview says third-party developers may not offer claude.ai login or rate limits for products without prior approval. Being owner-only does not establish an exception in that document. **P2: Claude subscription adapter remains disabled until Anthropic explicitly confirms this personal integration is permitted or grants approval.** Do not extract browser tokens, impersonate the CLI, or use undocumented OAuth to bypass this restriction. [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)

The documented fallback, if the owner later accepts it, is a locally configured OpenAI API key and/or ANTHROPIC_API_KEY, billed to the appropriate API account. The Claude SDK quickstart documents API-key setup. This is the permitted technical authentication route for a production implementation under the applicable API agreement, subject to account/model access; it does not resolve all contractual deployment questions. [Claude SDK quickstart](https://code.claude.com/docs/en/agent-sdk/quickstart)

Future shared usage requires a separate ADR: default to locally configured organization/API credentials, per-user authorization and attribution, and explicit organization approval. Never route teammate prompts through a personal subscription based merely on successful authentication. **P3: Shared subscription usage is blocked absent explicit provider authorization for that exact use.** Initial owner-only launch does not depend on P3 because that mode is disabled.

## Verified integration paths

Official documentation was fetched on 2026-11-12. Documentation verification is not runtime certification.

### Codex

Use `codex app-server` stdio; perform `initialize` then `initialized`. Create with `thread/start`, submit `turn/start`, recover with `thread/resume` and history reads. Consume `item/agentMessage/delta`, item lifecycle, and `turn/completed`. Forward `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, and supported permission requests to the owner; return the matching request ID and schema-defined decision. Handle `item/tool/requestUserInput` as structured questions. `serverRequest/resolved` invalidates prompts. Cancel with `turn/interrupt`; await interrupted completion. Generate TypeScript/JSON schemas from the pinned binary. Gate experimental methods explicitly. Unknown requests fail closed rather than auto-approve. [App-server contract](https://learn.chatgpt.com/docs/app-server)

### Claude

Use `query()` with streaming input (`AsyncIterable<SDKUserMessage>`) and `includePartialMessages: true`. Accumulate text deltas from `stream_event`; reconcile complete assistant blocks without duplicating text. Preserve final result/error distinctions. Subagent token deltas are not forwarded by the documented stream; do not promise them. [Streaming output](https://code.claude.com/docs/en/agent-sdk/streaming-output)

Use `canUseTool` for approvals; return `behavior: allow` with original `updatedInput`, or `behavior: deny` with explanation. Handle `AskUserQuestion` separately, preserve questions, and return answers in `updatedInput`. Include that tool when restricting the tool list. Honor callback abort signals. Permission rules can bypass this callback: configure restrictive rules and validate local policy before launch. Do not expose persistent allow choices in v1. [Approvals and questions](https://code.claude.com/docs/en/agent-sdk/user-input)

Call `Query.interrupt()` in streaming-input mode. Do not feed a second prompt while one is active: interrupt does not automatically cancel every queued message. Interrupt receipts require Claude Code 2.1.205 or later; older runtimes can return undefined. A receipt alone is not final completion. Escalate a hung cancellation to worker termination and label outcome uncertain. [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)

Persist the provider session ID locally and use explicit `resume` in a new query after restart. Sessions recover conversation history, not filesystem state, live callback promises, or exactly-once tool effects. Never use ambiguous “continue latest” for Discord routing. [Session recovery](https://code.claude.com/docs/en/agent-sdk/sessions)

## Supported versions and exclusions

Connector protocol draft: version 1. Production-certified provider versions: **none yet**. No dependencies are installed or tested in this repository. Do not claim that latest, an unbounded semver range, or documentation compatibility constitutes support.

Before staging, record an exact Codex package/binary version, checksum, generated-schema hash, platform and successful capability results. For Claude, pin an exact @anthropic-ai/claude-agent-sdk version and its actual Claude Code runtime, Node runtime, package lock and platform. Prefer the current TypeScript query API; the official overview labels TypeScript V2 removed. Require the 2.1.205-or-later receipt capability if exposing queue receipts; otherwise omit that optional capability. Version upgrades repeat contract tests and require an allowlist update. Initially target macOS and Linux only after platform-specific sandbox testing; Windows is unqualified.

Unsupported in v1: shared access, public execution, provider credential transport, automatic approval, persistent permission grants, arbitrary MCP/plugin installation, raw shell RPC, browser/computer control, cross-provider history migration, automatic replay of uncertain tool effects, recovery of live prompts across provider crashes, unattended subscription reauthentication, and filesystem rollback on cancellation. Codex clarification availability can depend on mode/version; fail capability qualification if structured questions cannot be exercised. Unsupported structured requests cancel safely and surface a capability error.

## Launch gates and implementation sequence

1. Provider validation: resolve P1/P2 for selected subscriptions; disable any provider without permission. Account creation, provider approval, login and installations are manual. API fallback requires the owner's choice. Archive exact official permission evidence and verify it remains applicable before release.
2. Adapter qualification: pin versions and implement all six capabilities above. Exercise auth expiry, streamed output, approval allow/deny/timeout, structured questions including free text, cancellation races, and restart recovery. Record fixtures and results without credentials. Exact versions and successful tests are a technical launch blocker.
3. Connector/service: implement enrollment, device revocation, journal, deduplication, local policy, outbound reconnection and adapter isolation. Test cross-owner/session rejection, tampered replies, replay, disconnects, and credential leakage.
4. Discord interface: owner-only commands and private results, buttons for approvals, modals for free text, paginated questions, cancellation and status. Verify current Discord API limits during implementation; coalesce edits and obey returned rate-limit/retry metadata. Never truncate decision-critical approval content: use a private full-detail view or reject.
5. Staging: manual bot installation and credentials; run end-to-end tasks on disposable workspaces, disconnect during tools and pending questions, restart each component, revoke membership/device, and verify no automatic reexecution. Demonstrate local sandbox and secret isolation, including tool attempts to read credential stores.
6. Production: manual deployment approval after permission evidence, pinned-version results, secret-isolation tests, recovery tests, retention settings and rollback procedure are complete. Ship owner-only ACLs; no separate “Review implementation” step is added.

Open provider permissions are explicit launch blockers, not assumptions hidden behind technical success. The planning deliverable is complete when paths and blockers are recorded; the product is not launch-ready merely because this ADR exists.
