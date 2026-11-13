import { transaction } from './index.js';

export type RevocationReason = 'dashboard' | 'local';

/**
 * Revokes a device identity in one transaction: the device row, every connection session and outstanding
 * challenge, every undelivered command, and every unfinished run bound to it. Returns false when the device
 * is unknown, owned by someone else, or already revoked. Callers close live sockets after commit.
 */
export async function revokeDevice(deviceId: string, ownerId: string, reason: RevocationReason): Promise<boolean> {
  return transaction(async c => {
    const device = await c.query('SELECT id FROM devices WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL FOR UPDATE', [deviceId, ownerId]);
    if (!device.rowCount) return false;
    await c.query('UPDATE devices SET revoked_at=now(), revoked_by=$2, revocation_reason=$3 WHERE id=$1', [deviceId, ownerId, reason]);
    await c.query('UPDATE device_sessions SET revoked_at=now(), ended_at=coalesce(ended_at,now()) WHERE device_id=$1 AND revoked_at IS NULL', [deviceId]);
    await c.query('UPDATE device_challenges SET consumed_at=now() WHERE device_id=$1 AND consumed_at IS NULL', [deviceId]);
    await c.query(`UPDATE runs r SET status='cancelled', updated_at=now() FROM outbox_events o
      WHERE o.run_id=r.id AND o.device_id=$1 AND r.status IN ('queued','running','awaiting_input')`, [deviceId]);
    await c.query('UPDATE outbox_events SET cancelled_at=now() WHERE device_id=$1 AND delivered_at IS NULL AND cancelled_at IS NULL', [deviceId]);
    await c.query('INSERT INTO audit_events(actor_id,action,resource_id) VALUES ($1,$2,$3)', [ownerId, 'device.revoked.' + reason, deviceId]);
    return true;
  });
}
