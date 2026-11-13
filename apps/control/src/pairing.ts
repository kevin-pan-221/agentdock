import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { pool, transaction } from '../../../packages/db/src/index.js';
import { canonicalPublicKey, deviceFingerprint, signingMessage, verifyDeviceSignature } from '../../../packages/protocol/src/identity.js';
import { HttpError, randomToken, sha256 } from './http.js';

export const PAIRING_TTL_SECONDS = 300;
export const POLL_INTERVAL_SECONDS = 2;
export const MAX_FAILED_COMPLETIONS = 3;
// RFC 8628 §6.1 style: no vowels (avoids words), no ambiguous digits. 20^8 ≈ 2^34.6 codes.
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const CODE_LENGTH = 8;

export function normalizeUserCode(input: string): string | undefined {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every(ch => CODE_ALPHABET.includes(ch)) ? code : undefined;
}

interface PairingRow {
  id: string; status: 'pending' | 'approved' | 'denied' | 'consumed'; public_key: string; fingerprint: string;
  device_name: string; approved_by: string | null; expires_at: Date; expired: boolean; failed_completions: number;
}

function stateError(row: PairingRow): HttpError {
  if (row.status === 'consumed') return new HttpError(409, 'code_already_used');
  if (row.status === 'denied') return new HttpError(410, 'pairing_denied');
  if (row.expired) return new HttpError(410, 'code_expired');
  if (row.status === 'approved') return new HttpError(409, 'already_approved');
  return new HttpError(409, 'not_approved');
}

export function createPairingService(secret: string, ownerId: string) {
  // Pairing codes are low-entropy, so they are keyed-hashed with a server secret rather than plain SHA-256.
  const userCodeHash = (normalized: string) => createHmac('sha256', secret).update('user-code\n' + normalized).digest('hex');
  const select = `SELECT p.*, p.expires_at <= now() AS expired FROM pairings p`;

  async function byUserCode(code: string): Promise<PairingRow> {
    const normalized = normalizeUserCode(code);
    const row = normalized && (await pool.query<PairingRow>(`${select} WHERE user_code_hash=$1`, [userCodeHash(normalized)])).rows[0];
    if (!row) throw new HttpError(404, 'invalid_code');
    return row;
  }

  return {
    async start(name: string, publicKey: string) {
      let canonical: string;
      try { canonical = canonicalPublicKey(publicKey); } catch { throw new HttpError(400, 'invalid_public_key'); }
      // A key is single-use: once registered (even if later revoked) it can never be paired again.
      if ((await pool.query('SELECT 1 FROM devices WHERE public_key=$1', [canonical])).rowCount) throw new HttpError(409, 'key_already_registered');
      const fingerprint = deviceFingerprint(canonical), deviceCode = randomToken(32), id = randomUUID();
      for (let i = 0; i < 5; i++) {
        const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
        const inserted = await pool.query(
          `INSERT INTO pairings(id,user_code_hash,device_code_hash,public_key,fingerprint,device_name,expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,now()+make_interval(secs=>$7)) ON CONFLICT (user_code_hash) DO NOTHING`,
          [id, userCodeHash(code), sha256(deviceCode), canonical, fingerprint, name, PAIRING_TTL_SECONDS]);
        if (inserted.rowCount) return { pairingId: id, deviceCode, userCode: code.slice(0, 4) + '-' + code.slice(4), fingerprint, expiresIn: PAIRING_TTL_SECONDS, interval: POLL_INTERVAL_SECONDS };
      }
      throw new HttpError(503, 'code_space_exhausted');
    },

    /** Shows the owner which device a code belongs to without changing anything. */
    async lookup(code: string) {
      const row = await byUserCode(code);
      if (row.status !== 'pending' || row.expired) throw stateError(row);
      return { pairingId: row.id, name: row.device_name, fingerprint: row.fingerprint, expiresAt: row.expires_at.toISOString() };
    },

    /** Owner approval. The owner must echo the fingerprint they were shown, binding approval to that exact key. */
    async approve(code: string, fingerprint: string, approver: string) {
      if (approver !== ownerId) throw new HttpError(403, 'not_owner');
      const row = await byUserCode(code);
      const approved = await pool.query(
        `UPDATE pairings SET status='approved', approved_by=$2, approved_at=now()
         WHERE id=$1 AND status='pending' AND expires_at>now() AND fingerprint=$3 RETURNING id`, [row.id, approver, fingerprint]);
      if (approved.rowCount) return { pairingId: row.id };
      const current = (await pool.query<PairingRow>(`${select} WHERE id=$1`, [row.id])).rows[0]!;
      if (current.status === 'pending' && !current.expired) throw new HttpError(409, 'identity_mismatch');
      throw stateError(current);
    },

    async poll(deviceCode: string) {
      const row = (await pool.query<PairingRow & { too_fast: boolean; owner_name: string | null }>(
        `UPDATE pairings p SET last_polled_at=now() FROM (SELECT id, last_polled_at FROM pairings WHERE device_code_hash=$1 FOR UPDATE) prev
         WHERE p.id=prev.id
         RETURNING p.*, p.expires_at<=now() AS expired,
           coalesce(prev.last_polled_at > now()-make_interval(secs=>$2), false) AS too_fast,
           (SELECT discord_username FROM users WHERE id=p.approved_by) AS owner_name`,
        [sha256(deviceCode), POLL_INTERVAL_SECONDS / 2])).rows[0];
      if (!row) throw new HttpError(404, 'invalid_device_code');
      if (row.too_fast) throw new HttpError(429, 'slow_down');
      if (row.status === 'consumed' || row.status === 'denied') return { status: row.status };
      if (row.expired) return { status: 'expired' as const };
      if (row.status === 'pending') return { status: 'pending' as const };
      return { status: 'approved' as const, fingerprint: row.fingerprint, owner: { id: row.approved_by!, username: row.owner_name } };
    },

    /**
     * Final step after the owner approved in the browser and the device owner confirmed locally. The device proves
     * possession of the paired key by signing the pairing id, the approving owner and its fingerprint. The pairing
     * row is locked and consumed in the same transaction that creates the device, so a code yields at most one device.
     */
    async complete(deviceCode: string, confirmedOwner: string, signature: string) {
      const outcome = await transaction(async c => {
        const row = (await c.query<PairingRow>(`${select} WHERE device_code_hash=$1 FOR UPDATE`, [sha256(deviceCode)])).rows[0];
        if (!row) return { error: new HttpError(404, 'invalid_device_code') };
        if (row.status !== 'approved' || row.expired) return { error: stateError(row) };
        const valid = confirmedOwner === row.approved_by
          && verifyDeviceSignature(row.public_key, signingMessage('pair-complete', row.id, row.approved_by, row.fingerprint), signature);
        if (!valid) {
          // Failure is committed (not rolled back) so repeated forgeries burn the pairing.
          await c.query(`UPDATE pairings SET failed_completions=failed_completions+1,
            status=CASE WHEN failed_completions+1>=$2 THEN 'denied' ELSE status END WHERE id=$1`, [row.id, MAX_FAILED_COMPLETIONS]);
          return { error: new HttpError(403, 'identity_mismatch') };
        }
        const deviceId = randomUUID();
        await c.query('INSERT INTO devices(id,owner_id,public_key,fingerprint,name) VALUES ($1,$2,$3,$4,$5)',
          [deviceId, row.approved_by, row.public_key, row.fingerprint, row.device_name]);
        await c.query("UPDATE pairings SET status='consumed', consumed_at=now(), device_id=$2 WHERE id=$1", [row.id, deviceId]);
        await c.query("INSERT INTO audit_events(actor_id,action,resource_id) VALUES ($1,'device.paired',$2)", [row.approved_by, deviceId]);
        return { deviceId, ownerId: row.approved_by!, fingerprint: row.fingerprint };
      });
      if ('error' in outcome) throw outcome.error;
      return outcome;
    },

    /** Local decline or abort: the pairing can never complete afterwards. */
    async cancel(deviceCode: string) {
      await pool.query("UPDATE pairings SET status='denied' WHERE device_code_hash=$1 AND status IN ('pending','approved')", [sha256(deviceCode)]);
    },
  };
}
