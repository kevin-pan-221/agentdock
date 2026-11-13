<img src="assets/icon.svg" width="64" height="64" alt="">

# test2

Created in [T3 Code](https://t3.codes).

## Discord orchestration design

- [Architecture decision and provider validation](docs/adr/0001-local-discord-agents.md)
- [Outbound connector protocol draft](docs/connector-protocol-v1.md)

Initial scope is owner-only with requested local subscription login. Provider permission and runtime qualification gates are documented before launch.

## Local development

Requires Node 22.13+ (CI uses 22.16), npm, and Docker Compose with a running Docker daemon.

```sh
cp .env.example .env
npm ci
docker compose up --build -d
```

Compose waits for Postgres health, runs the transactional migration, then starts the persistent service. Open http://localhost:3000 and enter `ADMIN_TOKEN` from `.env` (the example token is local development only). Create a device, copy its one-time-displayed device credential, then bind a workspace alias to it. The repository reference is metadata, never a remotely supplied execution path.

Run the connector on your machine, not on the hosted service:

```sh
export DEVICE_TOKEN='<credential from dashboard>'
node --env-file=.env --import tsx apps/connector/src/index.ts
```

Add the alias to `WORKSPACE_ALIASES` locally before starting the connector. It only accepts the configured owner and aliases. SQLite receipts in `.connector/` prevent repeated delivery from becoming repeated execution. Keep that directory private and persistent.

For hot reload, run only `docker compose up -d postgres`, then:

```sh
node --env-file=.env --import tsx packages/db/src/migrate.ts
node --env-file=.env --import tsx --watch apps/control/src/index.ts
```

Validation against the local database:

```sh
node --env-file=.env --import tsx packages/db/src/migrate.ts
node --env-file=.env --import tsx packages/db/src/migrate.ts
npm run lint
npm run typecheck
node --env-file=.env --import tsx --test tests/*.test.ts
```

Without `DATABASE_URL`, `npm test` runs unit tests and explicitly skips the Postgres integration test. CI supplies Postgres, applies migrations twice, and runs all checks.

## Discord and hosting

Set your real owner ID, guild ID and bot token in the service environment to enable Discord. Install the bot with `bot` and `applications.commands` scopes. `/run workspace:<UUID> prompt:<text>` queues work; `/status run:<UUID>` reads its status. Responses are ephemeral, mentions are disabled, and every command checks both owner and guild. No Message Content privileged intent is needed. The Gateway requires a persistent connection ([Discord documentation](https://github.com/discord/discord-api-docs/blob/main/developers/events/gateway.mdx)).

Deploy the container as **one always-on service replica**, with managed Postgres and a TLS reverse proxy supporting WebSocket upgrades on `/connector`. Do not use request-only/serverless hosting or scale-to-zero. The single-replica restriction matters because active socket fencing is process-local. Configure proxy idle timeout above 60 seconds; connector heartbeat runs every 15 seconds. Use `wss://` outside localhost. Supply a random admin token of at least 32 characters through the hosting secret store; protect the dashboard behind private network access. The admin token grants owner-level control and is held only in page memory. Device tokens are independent of provider authentication and stored only as SHA-256 digests server-side. Revoke with authenticated `POST /api/revoke` and `{"id":"device UUID"}`.

Back up Postgres and local connector journals. Apply migrations once before service rollout. Stop gracefully with SIGTERM. Outbox delivery is at-least-once; rows are locked with `SKIP LOCKED`, retried until durable terminal receipt, and deduplicated at both ends. Never interpret a dispatched command as successful execution.

## Implementation boundary

This implements the monorepo, durable schema, transactional queue, authenticated connector transport, owner linking dashboard, Discord queue/status UI, and provider adapter readiness interfaces. **Codex and Claude execution are not yet implemented or certified**: both adapters report `runtime_unqualified`; accepted tasks terminate with `provider_unqualified` without spawning a CLI. There is no API fallback, provider login flow, provider secret database field, or shared-user access.

The existing protocol document describes the target protocol, not the current subset. Signed device enrollment, expiring connection credentials, full stream sequencing/replay, native provider approval/clarification/cancel/recovery, workspace sandbox enforcement, retention jobs, and provider contract qualification remain future work. Pending decisions, grants, GitHub installations and repository routes have durable schema but no management UI or GitHub integration yet. The current dashboard uses explicit owner-generated device credentials rather than the target signed enrollment flow. Do not treat this foundation as production-ready provider orchestration.

With the stack running, `node scripts/smoke.mjs` verifies authenticated enrollment, workspace binding, task idempotency, connector WebSocket dispatch and persisted terminal receipt. It creates a test workspace and revokes its device afterward. Override `SMOKE_URL`, `ADMIN_TOKEN`, and `OWNER_DISCORD_ID` when using non-default local settings.
