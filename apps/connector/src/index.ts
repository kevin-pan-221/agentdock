import { hostname } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { osCredentialStore } from './credentials.js';
import { ConnectorError, pairDevice, readState, revokeLocally, startConnector, type ConnectorContext } from './client.js';

const env = z.object({
  CONTROL_URL: z.string().url().refine(s => s.startsWith('https:') || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(s), 'must be https (http only for localhost)'),
  OWNER_DISCORD_ID: z.preprocess(v => v === '' ? undefined : v, z.string().regex(/^\d{5,20}$/).optional()),
  WORKSPACE_ALIASES: z.string().default(''),
  JOURNAL_DIR: z.string().default('.connector'),
  DEVICE_NAME: z.string().min(1).max(80).optional(),
}).parse(process.env);

const ctx: ConnectorContext = { controlUrl: env.CONTROL_URL, stateDir: env.JOURNAL_DIR, store: osCredentialStore(), expectedOwnerId: env.OWNER_DISCORD_ID };
const command = process.argv[2] ?? 'run';

async function main() {
  if (command === 'pair') {
    const state = await pairDevice(ctx, {
      name: env.DEVICE_NAME ?? hostname().slice(0, 80),
      onCode: p => {
        console.log(`\nThis device's identity:  ${p.fingerprint}`);
        console.log(`Open on any browser:     ${p.verificationUri}`);
        console.log(`Enter this one-time code: ${p.userCode}   (expires in ${Math.round(p.expiresIn / 60)} minutes)`);
        console.log('Approve only if the browser shows the same device identity.\nWaiting for approval...');
      },
      confirm: async ({ owner, fingerprint }) => {
        console.log(`\nApproved by Discord account ${owner.username ?? '(unknown name)'} (ID ${owner.id}).`);
        console.log(`Approved device identity: ${fingerprint} (matches this machine).`);
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try { return (await rl.question('Type "pair" to bind this machine to that Discord account: ')).trim() === 'pair'; } finally { rl.close(); }
      },
    });
    console.log(`\nPaired. Device ID ${state.deviceId}. The device key is stored in the ${ctx.store.kind}.`);
    return;
  }
  if (command === 'status') {
    const s = readState(ctx.stateDir);
    console.log(s ? JSON.stringify({ deviceId: s.deviceId, owner: s.ownerId, fingerprint: s.fingerprint, controlUrl: s.controlUrl, pairedAt: s.pairedAt, revokedAt: s.revokedAt ?? null }, null, 2) : 'Not paired.');
    return;
  }
  if (command === 'revoke') {
    const { serverConfirmed } = await revokeLocally(ctx);
    console.log(serverConfirmed
      ? 'Device revoked on the control plane and its key deleted locally.'
      : 'Device key deleted locally, but the control plane did not confirm revocation. Revoke it from the dashboard too.');
    return;
  }
  if (command === 'run') {
    const connector = await startConnector(ctx, { aliases: env.WORKSPACE_ALIASES.split(',').filter(Boolean), onEvent: e => console.log('connector:', e) });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void connector.close());
    await connector.revoked;
    console.error('This device was revoked. Local credentials were deleted; pending work will not resume.');
    process.exitCode = 3;
    return;
  }
  throw new ConnectorError('usage', 'Usage: connector [pair|run|status|revoke]');
}

main().catch((e: unknown) => {
  console.error(e instanceof ConnectorError ? `${e.code}: ${e.message}` : 'connector_failed');
  process.exitCode = 1;
});
