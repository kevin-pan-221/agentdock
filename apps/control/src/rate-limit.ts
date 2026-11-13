import { pool } from '../../../packages/db/src/index.js';
import { HttpError } from './http.js';

export interface Limit { bucket: string; max: number; windowSeconds: number }

/**
 * Fixed-window limiter in Postgres. Every attempt is counted atomically before it is evaluated, so concurrent
 * guesses cannot slip past the limit and a correct code submitted after the limit is still refused.
 */
export async function consume(limit: Limit): Promise<boolean> {
  const r = await pool.query<{ count: number }>(
    `INSERT INTO rate_limits(bucket,window_start,count)
     VALUES ($1, to_timestamp(floor(extract(epoch FROM now())/$2::int)*$2::int), 1)
     ON CONFLICT (bucket,window_start) DO UPDATE SET count=rate_limits.count+1 RETURNING count`,
    [limit.bucket, limit.windowSeconds]);
  return r.rows[0]!.count <= limit.max;
}

/** Charges every bucket (no short-circuit, so each dimension sees the attempt) and rejects if any is exhausted. */
export async function enforce(...limits: Limit[]): Promise<void> {
  const results = await Promise.all(limits.map(consume));
  if (results.includes(false)) throw new HttpError(429, 'rate_limited');
}
