import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../../../packages/db/src/index.js';
import { HttpError, randomToken, sha256 } from './http.js';

export const OAUTH_STATE_TTL_SECONDS = 600;
export const WEB_SESSION_TTL_SECONDS = 1800;

export interface DiscordOAuthOptions {
  clientId: string; clientSecret: string; redirectUri: string;
  apiBase?: string; authorizeUrl?: string;
}

const tokenResponse = z.object({ access_token: z.string().min(1), token_type: z.string() });
const userResponse = z.object({ id: z.string().regex(/^\d{5,20}$/), username: z.string().min(1).max(64) });

/**
 * Discord is used only to establish who the owner is (scope `identify`). The access token is used once to read
 * the user ID, then revoked and discarded; it is never stored. No provider (Codex/Claude) credentials ever pass here.
 */
export class DiscordOAuth {
  private readonly api: string;
  private readonly authorize: string;
  constructor(private readonly o: DiscordOAuthOptions) {
    this.api = o.apiBase ?? 'https://discord.com/api/v10';
    this.authorize = o.authorizeUrl ?? 'https://discord.com/oauth2/authorize';
  }

  authorizationUrl(state: string): string {
    const url = new URL(this.authorize);
    url.search = new URLSearchParams({ response_type: 'code', client_id: this.o.clientId, scope: 'identify', state, redirect_uri: this.o.redirectUri, prompt: 'consent' }).toString();
    return url.toString();
  }

  private basic() { return 'Basic ' + Buffer.from(`${this.o.clientId}:${this.o.clientSecret}`).toString('base64'); }

  async identify(code: string): Promise<{ id: string; username: string }> {
    const token = await fetch(this.api + '/oauth2/token', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: this.basic(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.o.redirectUri }),
    });
    if (!token.ok) throw new HttpError(400, 'oauth_exchange_failed');
    const { access_token } = tokenResponse.parse(await token.json());
    try {
      const me = await fetch(this.api + '/users/@me', { headers: { Authorization: 'Bearer ' + access_token }, signal: AbortSignal.timeout(10_000) });
      if (!me.ok) throw new HttpError(400, 'oauth_identity_failed');
      return userResponse.parse(await me.json());
    } finally {
      await fetch(this.api + '/oauth2/token/revoke', {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: this.basic(), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: access_token, token_type_hint: 'access_token' }),
      }).catch(() => undefined);
    }
  }
}

/** Creates a random state. The raw value goes to the browser cookie and the authorize URL; only its hash is stored. */
export async function createOAuthState(): Promise<string> {
  const state = randomToken(32);
  await pool.query('INSERT INTO oauth_states(state_hash,expires_at) VALUES ($1, now()+make_interval(secs=>$2))', [sha256(state), OAUTH_STATE_TTL_SECONDS]);
  return state;
}

/**
 * Valid only if the callback's state equals the state cookie set on this browser (login CSRF protection) and the
 * stored state is unexpired and unconsumed; consumption is atomic so a callback can never be replayed.
 */
export async function consumeOAuthState(queryState: string | null, cookieState: string | undefined): Promise<void> {
  if (!queryState || !cookieState || queryState.length > 128 || cookieState.length > 128) throw new HttpError(400, 'invalid_state');
  if (!timingSafeEqual(Buffer.from(sha256(queryState)), Buffer.from(sha256(cookieState)))) throw new HttpError(400, 'invalid_state');
  const r = await pool.query('UPDATE oauth_states SET consumed_at=now() WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING 1', [sha256(queryState)]);
  if (!r.rowCount) throw new HttpError(400, 'invalid_state');
}

export async function createWebSession(userId: string): Promise<string> {
  const token = randomToken(32);
  await pool.query('INSERT INTO web_sessions(id,token_hash,user_id,expires_at) VALUES ($1,$2,$3,now()+make_interval(secs=>$4))',
    [randomUUID(), sha256(token), userId, WEB_SESSION_TTL_SECONDS]);
  return token;
}

export async function resolveWebSession(token: string | undefined): Promise<{ id: string; username: string | null } | undefined> {
  if (!token || token.length > 128) return undefined;
  const r = await pool.query<{ id: string; username: string | null }>(
    `SELECT u.id, u.discord_username AS username FROM web_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()`, [sha256(token)]);
  return r.rows[0];
}

export async function revokeWebSession(token: string | undefined): Promise<void> {
  if (token) await pool.query('UPDATE web_sessions SET revoked_at=now() WHERE token_hash=$1', [sha256(token)]);
}
