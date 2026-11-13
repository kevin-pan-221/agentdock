import { createServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { z, ZodError } from 'zod';
import type { Config } from '../../../packages/config/src/index.js';
import { pool, transaction } from '../../../packages/db/src/index.js';
import { enqueue } from '../../../packages/db/src/service.js';
import { revokeDevice } from '../../../packages/db/src/devices.js';
import { parseFrame, provider, REVOKED_CLOSE_CODE } from '../../../packages/protocol/src/index.js';
import { publicKeyPattern, signaturePattern, signingMessage, verifyDeviceSignature } from '../../../packages/protocol/src/identity.js';
import { HttpError, clientIp, cookie, parseCookies, randomToken, readJson, sendJson, sendPage, sha256 } from './http.js';
import { enforce, type Limit } from './rate-limit.js';
import { createPairingService } from './pairing.js';
import { DiscordOAuth, OAUTH_STATE_TTL_SECONDS, WEB_SESSION_TTL_SECONDS, consumeOAuthState, createOAuthState, createWebSession, resolveWebSession, revokeWebSession } from './oauth.js';

export interface ControlPlaneOptions {
  config: Config;
  /** Overrides for tests; production uses Discord's public endpoints. */
  discordApiBase?: string;
  discordAuthorizeUrl?: string;
  outboxIntervalMs?: number;
  heartbeatMs?: number;
}

const CHALLENGE_TTL_SECONDS = 60;
const uuid = z.string().uuid();
const deviceCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const userCode = z.string().min(1).max(32);
const fingerprint = z.string().regex(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){4}$/);
const signature = z.string().regex(signaturePattern);
// Pairing payloads are strict: provider credentials or any unexpected field are rejected, never stored.
const pairStart = z.object({ name: z.string().trim().min(1).max(80), publicKey: z.string().regex(publicKeyPattern) }).strict();
const pairComplete = z.object({ deviceCode, ownerId: z.string().regex(/^\d{5,20}$/), signature }).strict();
const challengeRequest = z.object({ deviceId: uuid, purpose: z.enum(['connect', 'revoke']) }).strict();
const signedRevoke = z.object({ deviceId: uuid, challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), signature }).strict();

const staticFiles: Record<string, [string, string]> = {
  '/': ['../../dashboard/index.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['../../dashboard/dashboard.js', 'text/javascript'],
  '/pair': ['../../dashboard/pair.html', 'text/html; charset=utf-8'],
  '/pair.js': ['../../dashboard/pair.js', 'text/javascript'],
};

export function createControlPlane(options: ControlPlaneOptions) {
  const cfg = options.config;
  const owner = cfg.OWNER_DISCORD_ID;
  const publicOrigin = new URL(cfg.PUBLIC_URL).origin;
  const secure = publicOrigin.startsWith('https:');
  const sessionCookie = secure ? '__Host-plane_session' : 'plane_session';
  const stateCookie = 'plane_oauth_state';
  const trustProxy = cfg.TRUST_PROXY === 'true';
  const pairing = createPairingService(cfg.PAIRING_SECRET, owner);
  const oauth = cfg.DISCORD_CLIENT_ID && cfg.DISCORD_CLIENT_SECRET
    ? new DiscordOAuth({ clientId: cfg.DISCORD_CLIENT_ID, clientSecret: cfg.DISCORD_CLIENT_SECRET, redirectUri: publicOrigin + '/oauth/discord/callback', apiBase: options.discordApiBase, authorizeUrl: options.discordAuthorizeUrl })
    : undefined;
  const sockets = new Map<string, { ws: WebSocket; sessionId: string }>();
  const ipLimit = (req: IncomingMessage, name: string, max: number, windowSeconds: number): Limit => ({ bucket: `${name}:ip:${clientIp(req, trustProxy)}`, max, windowSeconds });

  function disconnectRevoked(deviceId: string) {
    const live = sockets.get(deviceId);
    if (!live) return;
    sockets.delete(deviceId);
    if (live.ws.readyState === WebSocket.OPEN) live.ws.send(JSON.stringify({ type: 'device.revoked' }));
    live.ws.close(REVOKED_CLOSE_CODE, 'device_revoked');
  }

  async function revoke(deviceId: string, reason: 'dashboard' | 'local') {
    const revoked = await revokeDevice(deviceId, owner, reason);
    disconnectRevoked(deviceId);
    return revoked;
  }

  /** Owner authentication for the dashboard API: admin bearer token, or a Discord-authenticated owner session. */
  async function authenticateOwner(req: IncomingMessage): Promise<'admin' | 'session'> {
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (bearer !== undefined) {
      if (timingSafeEqual(Buffer.from(sha256(bearer)), Buffer.from(sha256(cfg.ADMIN_TOKEN)))) return 'admin';
      throw new HttpError(401, 'unauthorized');
    }
    const session = await resolveWebSession(parseCookies(req).get(sessionCookie));
    if (session?.id !== owner) throw new HttpError(401, 'unauthorized');
    // Cookie-authenticated state changes must come from our own origin (SameSite=Lax is the first layer).
    if (req.method !== 'GET' && req.headers.origin !== publicOrigin) throw new HttpError(403, 'bad_origin');
    return 'session';
  }

  async function ownerSession(req: IncomingMessage) {
    const session = await resolveWebSession(parseCookies(req).get(sessionCookie));
    if (session?.id !== owner) throw new HttpError(401, 'login_required');
    if (req.method !== 'GET' && req.headers.origin !== publicOrigin) throw new HttpError(403, 'bad_origin');
    return session;
  }

  async function route(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams) {
    const method = req.method ?? 'GET';
    const file = method === 'GET' ? staticFiles[path] : undefined;
    if (file) {
      res.writeHead(200, { 'Content-Type': file[1] });
      res.end(await readFile(new URL(file[0], import.meta.url)));
      return;
    }
    if (path === '/health') { await pool.query('SELECT 1'); sendJson(res, 200, { ok: true }); return; }

    // ---- Discord OAuth owner login (browser) ----
    if (method === 'GET' && path === '/oauth/discord/start') {
      if (!oauth) { sendPage(res, 503, 'Discord login unavailable', 'Configure DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to enable owner login.'); return; }
      await enforce(ipLimit(req, 'oauth-start', 30, 600));
      const state = await createOAuthState();
      res.writeHead(302, { Location: oauth.authorizationUrl(state), 'Set-Cookie': cookie(stateCookie, state, { path: '/oauth/discord', maxAge: OAUTH_STATE_TTL_SECONDS, secure, sameSite: 'Lax' }) });
      res.end();
      return;
    }
    if (method === 'GET' && path === '/oauth/discord/callback') {
      if (!oauth) throw new HttpError(503, 'oauth_disabled');
      await enforce(ipLimit(req, 'oauth-callback', 30, 600));
      const clearState = cookie(stateCookie, '', { path: '/oauth/discord', maxAge: 0, secure, sameSite: 'Lax' });
      res.setHeader('Set-Cookie', clearState);
      try { await consumeOAuthState(query.get('state'), parseCookies(req).get(stateCookie)); } catch {
        sendPage(res, 400, 'Sign-in rejected', 'The sign-in request was invalid, expired or already used. Start again from the pairing page.'); return;
      }
      const code = query.get('code');
      if (!code || code.length > 512) { sendPage(res, 400, 'Sign-in cancelled', 'Discord did not return an authorization code.'); return; }
      let user: { id: string; username: string };
      try { user = await oauth.identify(code); } catch {
        sendPage(res, 502, 'Sign-in failed', 'Discord did not confirm your identity. Start again from the pairing page.'); return;
      }
      if (user.id !== owner) { sendPage(res, 403, 'Not authorized', 'This Discord account is not the owner of this control plane. No session was created.'); return; }
      await pool.query('UPDATE users SET discord_username=$2, oauth_linked_at=now() WHERE id=$1', [owner, user.username]);
      const token = await createWebSession(owner);
      res.writeHead(303, { Location: '/pair', 'Set-Cookie': [clearState, cookie(sessionCookie, token, { path: '/', maxAge: WEB_SESSION_TTL_SECONDS, secure, sameSite: 'Lax' })] });
      res.end();
      return;
    }

    // ---- Owner pairing approval (browser, owner session) ----
    if (path === '/pair/api/me' && method === 'GET') {
      const session = await ownerSession(req);
      sendJson(res, 200, { owner: { id: session.id, username: session.username } });
      return;
    }
    if (path === '/pair/api/logout' && method === 'POST') {
      await ownerSession(req);
      await revokeWebSession(parseCookies(req).get(sessionCookie));
      res.setHeader('Set-Cookie', cookie(sessionCookie, '', { path: '/', maxAge: 0, secure, sameSite: 'Lax' }));
      sendJson(res, 200, {});
      return;
    }
    if ((path === '/pair/api/lookup' || path === '/pair/api/approve') && method === 'POST') {
      const session = await ownerSession(req);
      const body = await readJson(req);
      // Every code submission counts against both the owner and the client address, before the code is checked.
      await enforce({ bucket: `pair-code:owner:${session.id}`, max: 10, windowSeconds: 900 }, ipLimit(req, 'pair-code', 10, 900));
      if (path === '/pair/api/lookup') {
        const { code } = z.object({ code: userCode }).strict().parse(body);
        sendJson(res, 200, await pairing.lookup(code));
      } else {
        const b = z.object({ code: userCode, fingerprint }).strict().parse(body);
        sendJson(res, 200, await pairing.approve(b.code, b.fingerprint, session.id));
      }
      return;
    }

    // ---- Connector pairing (unauthenticated, rate-limited, device-code bound) ----
    if (method === 'POST' && path === '/pair/start') {
      if (!oauth) throw new HttpError(503, 'pairing_disabled');
      await enforce(ipLimit(req, 'pair-start', 20, 600));
      const b = pairStart.parse(await readJson(req, 4096));
      sendJson(res, 200, { ...(await pairing.start(b.name, b.publicKey)), verificationUri: publicOrigin + '/pair' });
      return;
    }
    if (method === 'POST' && path === '/pair/poll') {
      await enforce(ipLimit(req, 'pair-poll', 600, 600));
      const b = z.object({ deviceCode }).strict().parse(await readJson(req, 4096));
      sendJson(res, 200, await pairing.poll(b.deviceCode));
      return;
    }
    if (method === 'POST' && path === '/pair/complete') {
      await enforce(ipLimit(req, 'pair-complete', 30, 600));
      const b = pairComplete.parse(await readJson(req, 4096));
      sendJson(res, 200, await pairing.complete(b.deviceCode, b.ownerId, b.signature));
      return;
    }
    if (method === 'POST' && path === '/pair/cancel') {
      await enforce(ipLimit(req, 'pair-complete', 30, 600));
      const b = z.object({ deviceCode }).strict().parse(await readJson(req, 4096));
      await pairing.cancel(b.deviceCode);
      sendJson(res, 200, {});
      return;
    }

    // ---- Connector challenge-signed operations ----
    if (method === 'POST' && path === '/connector/challenge') {
      await enforce(ipLimit(req, 'challenge', 120, 60));
      const b = challengeRequest.parse(await readJson(req, 4096));
      const device = (await pool.query<{ revoked: boolean }>('SELECT revoked_at IS NOT NULL AS revoked FROM devices WHERE id=$1 AND owner_id=$2', [b.deviceId, owner])).rows[0];
      if (!device) throw new HttpError(404, 'unknown_device');
      if (device.revoked) throw new HttpError(403, 'device_revoked');
      const challenge = randomToken(32);
      await pool.query('INSERT INTO device_challenges(nonce_hash,device_id,purpose,expires_at) VALUES ($1,$2,$3,now()+make_interval(secs=>$4))', [sha256(challenge), b.deviceId, b.purpose, CHALLENGE_TTL_SECONDS]);
      sendJson(res, 200, { challenge, expiresIn: CHALLENGE_TTL_SECONDS });
      return;
    }
    if (method === 'POST' && path === '/connector/revoke') {
      await enforce(ipLimit(req, 'connector-revoke', 30, 600));
      const b = signedRevoke.parse(await readJson(req, 4096));
      if (!(await verifyChallenge(b.deviceId, 'revoke', b.challenge, b.signature))) throw new HttpError(401, 'invalid_signature');
      sendJson(res, 200, { revoked: await revoke(b.deviceId, 'local') });
      return;
    }

    // ---- Owner dashboard API ----
    if (path.startsWith('/api/')) {
      await authenticateOwner(req);
      if (method === 'GET' && path === '/api/state') {
        const [devices, workspaces, runs] = await Promise.all([
          pool.query('SELECT id,name,fingerprint,created_at,revoked_at,revocation_reason FROM devices WHERE owner_id=$1 ORDER BY created_at DESC', [owner]),
          pool.query('SELECT * FROM workspaces WHERE owner_id=$1', [owner]),
          pool.query('SELECT r.id,r.status FROM runs r JOIN tasks t ON t.id=r.task_id WHERE t.actor_id=$1 ORDER BY r.created_at DESC LIMIT 50', [owner])]);
        sendJson(res, 200, { devices: devices.rows.map(d => ({ ...d, connected: sockets.has(d.id) })), workspaces: workspaces.rows, runs: runs.rows });
        return;
      }
      const body = await readJson(req);
      if (method === 'POST' && path === '/api/revoke') {
        const { id } = z.object({ id: uuid }).strict().parse(body);
        sendJson(res, 200, { revoked: await revoke(id, 'dashboard') });
        return;
      }
      if (method === 'POST' && path === '/api/workspaces') {
        const b = z.object({ deviceId: uuid, alias: z.string().regex(/^[a-z0-9-]{1,80}$/), repositoryRef: z.string().min(1).max(200), provider }).strict().parse(body);
        const id = randomUUID();
        const r = await pool.query('INSERT INTO workspaces(id,owner_id,device_id,guild_id,alias,repository_ref,provider) SELECT $1,$2,id,$3,$4,$5,$6 FROM devices WHERE id=$7 AND owner_id=$2 AND revoked_at IS NULL RETURNING id', [id, owner, cfg.GUILD_ID, b.alias, b.repositoryRef, b.provider, b.deviceId]);
        if (!r.rowCount) throw new HttpError(400, 'device');
        sendJson(res, 200, { id });
        return;
      }
      if (method === 'POST' && path === '/api/tasks') {
        const b = z.object({ workspaceId: uuid, text: z.string().min(1).max(16000), key: z.string().min(1).max(100) }).strict().parse(body);
        sendJson(res, 200, { id: await enqueue(b.workspaceId, owner, cfg.GUILD_ID, b.text, b.key) });
        return;
      }
    }
    throw new HttpError(404, 'not_found');
  }

  const server: Server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL(req.url ?? '/', 'http://localhost');
    route(req, res, url.pathname, url.searchParams).catch((e: unknown) => {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof HttpError) sendJson(res, e.status, { error: e.code });
      else if (e instanceof ZodError) sendJson(res, 400, { error: 'invalid_request' });
      else sendJson(res, 400, { error: 'request_rejected' });
    });
  });

  /** Atomically consumes a single-use challenge and checks the device's signature over it. */
  async function verifyChallenge(deviceId: string, purpose: 'connect' | 'revoke', challenge: string, sig: string): Promise<boolean> {
    return transaction(async c => {
      const consumed = await c.query('UPDATE device_challenges SET consumed_at=now() WHERE nonce_hash=$1 AND device_id=$2 AND purpose=$3 AND consumed_at IS NULL AND expires_at>now() RETURNING 1', [sha256(challenge), deviceId, purpose]);
      if (!consumed.rowCount) return false;
      const device = (await c.query<{ public_key: string }>('SELECT public_key FROM devices WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL FOR SHARE', [deviceId, owner])).rows[0];
      return !!device && verifyDeviceSignature(device.public_key, signingMessage(purpose, deviceId, challenge), sig);
    });
  }

  /** Authenticates a connection and records a revocable session in the same transaction that checks the device. */
  async function openSession(deviceId: string, challenge: string, sig: string): Promise<string | undefined> {
    return transaction(async c => {
      const consumed = await c.query("UPDATE device_challenges SET consumed_at=now() WHERE nonce_hash=$1 AND device_id=$2 AND purpose='connect' AND consumed_at IS NULL AND expires_at>now() RETURNING 1", [sha256(challenge), deviceId]);
      if (!consumed.rowCount) return undefined;
      const device = (await c.query<{ public_key: string }>('SELECT public_key FROM devices WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL FOR SHARE', [deviceId, owner])).rows[0];
      if (!device || !verifyDeviceSignature(device.public_key, signingMessage('connect', deviceId, challenge), sig)) return undefined;
      const sessionId = randomUUID();
      await c.query('UPDATE device_sessions SET ended_at=now() WHERE device_id=$1 AND ended_at IS NULL', [deviceId]);
      await c.query('INSERT INTO device_sessions(id,device_id) VALUES ($1,$2)', [sessionId, deviceId]);
      return sessionId;
    });
  }

  const sessionRevoked = async (sessionId: string) =>
    !!(await pool.query('SELECT 1 FROM device_sessions WHERE id=$1 AND revoked_at IS NOT NULL', [sessionId])).rowCount;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 262144 });
  server.on('upgrade', (req, socket, head) => {
    const reject = (status: number) => { socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    void (async () => {
      if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/connector') { reject(404); return; }
      const deviceId = String(req.headers['x-device-id'] ?? ''), challenge = String(req.headers['x-device-challenge'] ?? ''), sig = String(req.headers['x-device-signature'] ?? '');
      if (!uuid.safeParse(deviceId).success || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !signaturePattern.test(sig)) { reject(401); return; }
      const sessionId = await openSession(deviceId, challenge, sig);
      if (!sessionId) { reject(401); return; }
      wss.handleUpgrade(req, socket, head, ws => void attach(ws, deviceId, sessionId));
    })().catch(() => socket.destroy());
  });

  async function attach(ws: WebSocket, deviceId: string, sessionId: string) {
    const previous = sockets.get(deviceId);
    sockets.set(deviceId, { ws, sessionId });
    previous?.ws.close(4001, 'replaced');
    const current = () => sockets.get(deviceId)?.sessionId === sessionId;
    const closeIfRevoked = async () => { if (await sessionRevoked(sessionId)) { if (current()) sockets.delete(deviceId); ws.send(JSON.stringify({ type: 'device.revoked' })); ws.close(REVOKED_CLOSE_CODE, 'device_revoked'); return true; } return false; };
    // A revocation that committed between authentication and registration would otherwise miss this socket.
    if (await closeIfRevoked()) return;
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false; ws.ping();
      void closeIfRevoked().catch(() => ws.terminate());
    }, options.heartbeatMs ?? 15000);
    ws.on('close', () => {
      clearInterval(heartbeat);
      if (current()) sockets.delete(deviceId);
      void pool.query('UPDATE device_sessions SET ended_at=coalesce(ended_at,now()) WHERE id=$1', [sessionId]).catch(() => undefined);
    });
    ws.on('message', data => {
      void (async () => {
        if (!current()) return;
        const event = parseFrame(data.toString());
        if (event.type !== 'turn.terminal') throw Error('unexpected');
        await transaction(async c => {
          const valid = await c.query(`SELECT o.id FROM outbox_events o JOIN devices d ON d.id=o.device_id JOIN device_sessions s ON s.device_id=d.id
            WHERE o.id=$1 AND o.run_id=$2 AND o.device_id=$3 AND s.id=$4 AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND o.cancelled_at IS NULL
            FOR UPDATE OF o`, [event.id, event.runId, deviceId, sessionId]);
          if (!valid.rowCount) throw Error('binding');
          const receipt = await c.query('INSERT INTO inbox_events(id,device_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id', [event.id, deviceId]);
          if (!receipt.rowCount) return;
          await c.query("UPDATE runs SET status=$1,updated_at=now() WHERE id=$2 AND status='queued'", [event.status, event.runId]);
          await c.query('UPDATE outbox_events SET delivered_at=now() WHERE id=$1', [event.id]);
        });
      })().catch(() => ws.close(1008, 'invalid_event'));
    });
  }

  let polling = false;
  const outboxTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    void transaction(async c => {
      const rows = await c.query(`SELECT o.* FROM outbox_events o JOIN devices d ON d.id=o.device_id
        WHERE o.delivered_at IS NULL AND o.cancelled_at IS NULL AND o.available_at<=now() AND d.revoked_at IS NULL
        ORDER BY o.available_at LIMIT 20 FOR UPDATE OF o SKIP LOCKED`);
      for (const row of rows.rows) {
        const ws = sockets.get(row.device_id)?.ws;
        if (ws?.readyState !== WebSocket.OPEN) continue;
        ws.send(JSON.stringify(row.payload));
        await c.query("UPDATE outbox_events SET attempts=attempts+1,available_at=now()+interval '10 seconds' WHERE id=$1", [row.id]);
      }
    }).catch(() => console.error('outbox_poll_failed')).finally(() => { polling = false; });
  }, options.outboxIntervalMs ?? 1000);

  // Pairing rows are kept a day after expiry so reuse of a recent code reports "already used" rather than "invalid".
  const sweepTimer = setInterval(() => {
    void Promise.all([
      pool.query("DELETE FROM pairings WHERE expires_at < now()-interval '1 day'"),
      pool.query('DELETE FROM oauth_states WHERE expires_at < now()'),
      pool.query('DELETE FROM device_challenges WHERE expires_at < now()'),
      pool.query('DELETE FROM web_sessions WHERE expires_at < now()'),
      pool.query("DELETE FROM rate_limits WHERE window_start < now()-interval '1 hour'"),
    ]).catch(() => console.error('sweep_failed'));
  }, 60_000);

  return {
    server,
    async init() {
      await transaction(async c => {
        await c.query('INSERT INTO users(id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
        await c.query('INSERT INTO guilds VALUES ($1,$2) ON CONFLICT DO NOTHING', [cfg.GUILD_ID, owner]);
      });
    },
    async listen(port: number, host: string): Promise<number> {
      await new Promise<void>(resolve => server.listen(port, host, resolve));
      return (server.address() as AddressInfo).port;
    },
    connectedDevices: () => [...sockets.keys()],
    async close() {
      clearInterval(outboxTimer); clearInterval(sweepTimer);
      for (const { ws } of sockets.values()) ws.terminate();
      wss.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
