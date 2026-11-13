import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { parseFrame, REVOKED_CLOSE_CODE } from '../../../packages/protocol/src/index.js';
import { deviceFingerprint, signingMessage } from '../../../packages/protocol/src/identity.js';
import { adapters } from '../../../packages/providers/src/index.js';
import type { CredentialStore } from './credentials.js';

export class ConnectorError extends Error {
  constructor(readonly code: string, message?: string) { super(message ?? code); }
}

export interface ConnectorContext {
  /** Control plane origin, e.g. https://plane.example.com (http only for localhost). */
  controlUrl: string;
  /** Private local directory for device state and the delivery journal. */
  stateDir: string;
  store: CredentialStore;
  /** When set, pairing refuses any approving Discord account other than this one. */
  expectedOwnerId?: string;
}

const stateSchema = z.object({
  version: z.literal(1), deviceId: z.string().uuid(), ownerId: z.string(), ownerName: z.string().nullable(),
  fingerprint: z.string(), controlUrl: z.string(), credentialAccount: z.string(), pairedAt: z.string(),
  revokedAt: z.string().optional(),
});
export type DeviceState = z.infer<typeof stateSchema>;

const statePath = (dir: string) => join(dir, 'device.json');
export function readState(dir: string): DeviceState | undefined {
  return existsSync(statePath(dir)) ? stateSchema.parse(JSON.parse(readFileSync(statePath(dir), 'utf8'))) : undefined;
}
function writeState(dir: string, state: DeviceState) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = statePath(dir) + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, statePath(dir));
  chmodSync(statePath(dir), 0o600);
}

/** Credential-store account: one identity per control plane and state directory, so several connectors can coexist. */
export function credentialAccount(controlUrl: string, stateDir: string): string {
  return 'device-key:' + createHash('sha256').update(new URL(controlUrl).origin + '\n' + resolve(stateDir)).digest('hex').slice(0, 24);
}

async function post(ctx: ConnectorContext, path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await fetch(new URL(path, ctx.controlUrl), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const data = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { status: r.status, data };
}

const startResponse = z.object({ pairingId: z.string().uuid(), deviceCode: z.string(), userCode: z.string(), fingerprint: z.string(), expiresIn: z.number().int().positive(), interval: z.number().int().positive(), verificationUri: z.string().url() });
const pollResponse = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }), z.object({ status: z.literal('expired') }),
  z.object({ status: z.literal('denied') }), z.object({ status: z.literal('consumed') }),
  z.object({ status: z.literal('approved'), fingerprint: z.string(), owner: z.object({ id: z.string(), username: z.string().nullable() }) }),
]);

export interface PairingPrompt { userCode: string; verificationUri: string; fingerprint: string; expiresIn: number }
export interface ApprovalDetails { owner: { id: string; username: string | null }; fingerprint: string }
export interface PairOptions {
  name: string;
  /** Show the code, verification URL and local fingerprint to the person at this machine. */
  onCode(prompt: PairingPrompt): void;
  /** Local confirmation that the approving Discord account is the intended owner. Must return true to bind. */
  confirm(details: ApprovalDetails): Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Pairs this machine: generates an Ed25519 key, obtains a one-time code, waits for owner approval in the browser,
 * verifies the approved identity locally and requires local confirmation before proving key possession.
 */
export async function pairDevice(ctx: ConnectorContext, o: PairOptions): Promise<DeviceState> {
  const existing = readState(ctx.stateDir);
  if (existing && !existing.revokedAt) throw new ConnectorError('already_paired', 'This connector is already paired. Revoke it before pairing again.');
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  const localFingerprint = deviceFingerprint(spki);

  const started = await post(ctx, '/pair/start', { name: o.name, publicKey: spki });
  if (started.status !== 200) throw new ConnectorError(String(started.data.error ?? 'pair_start_failed'));
  const s = startResponse.parse(started.data);
  if (s.fingerprint !== localFingerprint) throw new ConnectorError('identity_mismatch', 'The service registered a different device key than this machine generated.');
  o.onCode({ userCode: s.userCode, verificationUri: s.verificationUri, fingerprint: localFingerprint, expiresIn: s.expiresIn });

  const cancel = () => post(ctx, '/pair/cancel', { deviceCode: s.deviceCode }).catch(() => undefined);
  const deadline = Date.now() + s.expiresIn * 1000;
  let interval = s.interval * 1000;
  let approval: ApprovalDetails | undefined;
  while (!approval) {
    if (Date.now() > deadline) throw new ConnectorError('code_expired', 'The pairing code expired. Run pairing again.');
    await sleep(interval);
    const polled = await post(ctx, '/pair/poll', { deviceCode: s.deviceCode });
    if (polled.status === 429) { interval += 1000; continue; }
    if (polled.status !== 200) throw new ConnectorError(String(polled.data.error ?? 'pair_poll_failed'));
    const p = pollResponse.parse(polled.data);
    if (p.status === 'expired') throw new ConnectorError('code_expired', 'The pairing code expired. Run pairing again.');
    if (p.status === 'denied' || p.status === 'consumed') throw new ConnectorError('pairing_' + p.status);
    if (p.status === 'approved') approval = { owner: p.owner, fingerprint: p.fingerprint };
  }

  // Local identity checks happen before anything is signed.
  if (approval.fingerprint !== localFingerprint) { await cancel(); throw new ConnectorError('identity_mismatch', 'The approved device identity does not match this machine.'); }
  if (ctx.expectedOwnerId && approval.owner.id !== ctx.expectedOwnerId) { await cancel(); throw new ConnectorError('owner_mismatch', 'Approved by a Discord account other than the configured owner.'); }
  if (!(await o.confirm(approval))) { await cancel(); throw new ConnectorError('declined', 'Pairing declined locally.'); }

  // Persist the key before the server creates the device, so a store failure cannot strand a server identity.
  const account = credentialAccount(ctx.controlUrl, ctx.stateDir);
  await ctx.store.set(account, privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'));
  const signature = sign(null, signingMessage('pair-complete', s.pairingId, approval.owner.id, localFingerprint), privateKey).toString('base64url');
  const completed = await post(ctx, '/pair/complete', { deviceCode: s.deviceCode, ownerId: approval.owner.id, signature }).catch(() => ({ status: 0, data: {} as Record<string, unknown> }));
  const done = z.object({ deviceId: z.string().uuid(), ownerId: z.string(), fingerprint: z.string() }).safeParse(completed.data);
  if (completed.status !== 200 || !done.success || done.data.fingerprint !== localFingerprint || done.data.ownerId !== approval.owner.id) {
    await ctx.store.delete(account);
    throw new ConnectorError(String(completed.data.error ?? 'pair_complete_failed'));
  }
  const state: DeviceState = { version: 1, deviceId: done.data.deviceId, ownerId: approval.owner.id, ownerName: approval.owner.username, fingerprint: localFingerprint, controlUrl: new URL(ctx.controlUrl).origin, credentialAccount: account, pairedAt: new Date().toISOString() };
  writeState(ctx.stateDir, state);
  return state;
}

async function loadIdentity(ctx: ConnectorContext): Promise<{ state: DeviceState; key: KeyObject }> {
  const state = readState(ctx.stateDir);
  if (!state) throw new ConnectorError('not_paired', 'Run pairing first.');
  if (state.revokedAt) throw new ConnectorError('device_revoked', 'This device identity was revoked. Pair again to create a new identity.');
  if (state.controlUrl !== new URL(ctx.controlUrl).origin) throw new ConnectorError('control_url_mismatch');
  const secret = await ctx.store.get(state.credentialAccount);
  if (!secret) throw new ConnectorError('credential_missing', 'Device key not found in the OS credential store. Revoke this device and pair again.');
  return { state, key: createPrivateKey({ key: Buffer.from(secret, 'base64url'), format: 'der', type: 'pkcs8' }) };
}

/** Deletes local credentials and marks the identity revoked so it can never reconnect or resume work. */
async function forgetIdentity(ctx: ConnectorContext, state: DeviceState) {
  await ctx.store.delete(state.credentialAccount);
  writeState(ctx.stateDir, { ...state, revokedAt: new Date().toISOString() });
}

export interface RunOptions {
  aliases: string[];
  reconnectBaseMs?: number;
  onEvent?: (event: 'connected' | 'disconnected' | 'revoked' | 'command') => void;
}

export async function startConnector(ctx: ConnectorContext, o: RunOptions) {
  const { state, key } = await loadIdentity(ctx);
  mkdirSync(ctx.stateDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(ctx.stateDir, 'journal.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  const wsUrl = new URL('/connector', ctx.controlUrl);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  let stopped = false, attempt = 0, socket: WebSocket | undefined, retry: ReturnType<typeof setTimeout> | undefined;
  let markRevoked!: () => void;
  const revoked = new Promise<void>(r => { markRevoked = r; });

  async function onRevoked() {
    if (stopped) return;
    stopped = true;
    clearTimeout(retry);
    socket?.terminate();
    db.close();
    await forgetIdentity(ctx, state);
    o.onEvent?.('revoked');
    markRevoked();
  }

  function scheduleReconnect() {
    if (stopped) return;
    const base = o.reconnectBaseMs ?? 1000;
    retry = setTimeout(() => void connect().catch(scheduleReconnect), Math.min(30_000, base * 2 ** attempt++) + Math.random() * base);
  }

  async function connect() {
    if (stopped) return;
    const ch = await post(ctx, '/connector/challenge', { deviceId: state.deviceId, purpose: 'connect' });
    if (ch.status === 403 && ch.data.error === 'device_revoked') { await onRevoked(); return; }
    if (ch.status !== 200 || typeof ch.data.challenge !== 'string') throw Error('challenge_failed');
    const signature = sign(null, signingMessage('connect', state.deviceId, ch.data.challenge), key).toString('base64url');
    const ws = new WebSocket(wsUrl, { headers: { 'X-Device-Id': state.deviceId, 'X-Device-Challenge': ch.data.challenge, 'X-Device-Signature': signature }, maxPayload: 262144 });
    socket = ws;
    ws.on('error', () => undefined);
    ws.on('open', () => { attempt = 0; o.onEvent?.('connected'); });
    ws.on('close', code => {
      if (socket !== ws) return;
      o.onEvent?.('disconnected');
      if (code === REVOKED_CLOSE_CODE) void onRevoked(); else scheduleReconnect();
    });
    ws.on('message', data => void (async () => {
      if (stopped) return;
      const message = parseFrame(data.toString());
      if (message.type === 'device.revoked') { await onRevoked(); return; }
      if (message.type !== 'turn.start') throw Error('unexpected');
      o.onEvent?.('command');
      const prior = db.prepare('SELECT payload FROM receipts WHERE id=?').get(message.id);
      if (prior) { ws.send(String(prior.payload)); return; }
      const allowed = message.owner === state.ownerId && o.aliases.includes(message.workspace);
      await adapters[message.provider].probe();
      const result = JSON.stringify({ type: 'turn.terminal', id: message.id, runId: message.runId, status: 'failed', code: allowed ? 'provider_unqualified' : 'workspace_denied' });
      if (stopped) return;
      db.prepare('INSERT INTO receipts VALUES (?,?)').run(message.id, result);
      ws.send(result);
    })().catch(() => ws.close(1008, 'invalid_command')));
  }

  await connect().catch(scheduleReconnect);
  return {
    state,
    revoked,
    connected: () => socket?.readyState === WebSocket.OPEN,
    async close() {
      if (stopped) return;
      stopped = true; clearTimeout(retry);
      socket?.close(); db.close();
    },
  };
}

/**
 * Local revocation: proves key possession to revoke the identity server-side, then deletes the key from the OS
 * credential store regardless. If the service is unreachable the device still cannot reconnect (its key is gone),
 * but the owner should also revoke it from the dashboard so queued work is cancelled.
 */
export async function revokeLocally(ctx: ConnectorContext): Promise<{ serverConfirmed: boolean }> {
  const state = readState(ctx.stateDir);
  if (!state) throw new ConnectorError('not_paired');
  if (state.revokedAt) return { serverConfirmed: false };
  let serverConfirmed = false;
  try {
    const { key } = await loadIdentity(ctx);
    const ch = await post(ctx, '/connector/challenge', { deviceId: state.deviceId, purpose: 'revoke' });
    if (ch.status === 403 && ch.data.error === 'device_revoked') serverConfirmed = true;
    else if (ch.status === 200 && typeof ch.data.challenge === 'string') {
      const signature = sign(null, signingMessage('revoke', state.deviceId, ch.data.challenge), key).toString('base64url');
      const r = await post(ctx, '/connector/revoke', { deviceId: state.deviceId, challenge: ch.data.challenge, signature });
      serverConfirmed = r.status === 200;
    }
  } catch { /* fall through to local deletion */ }
  await forgetIdentity(ctx, state);
  return { serverConfirmed };
}
