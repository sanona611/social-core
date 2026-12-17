import type { Pool, QueryResultRow } from "pg";
import type { RateLimitPersistence } from "../rate-limit/rate-limit.types.js";
import type { AppId } from "../identity/identity.types.js";

interface RateLimitRow extends QueryResultRow {
  tokens: string | number;
  updated_at: Date;
  last_allowed: boolean;
}

/** Trusted shared persistence adapter. Never expose it to tenant SQL roles or clients. */
export class PostgresRateLimitPersistence implements RateLimitPersistence {
  constructor(private readonly pool: Pool) {}

  async consume(input: {
    readonly appId: AppId;
    readonly policyKey: string;
    readonly subjectHash: string;
    readonly capacity: number;
    readonly refillPerSecond: number;
    readonly cost: number;
    readonly now: Date;
  }): Promise<{ readonly tokens: number; readonly updatedAt: Date; readonly allowed: boolean }> {
    const result = await this.pool.query<RateLimitRow>(
      `INSERT INTO social_rate_limit_buckets
        (app_id, policy_key, subject_hash, tokens, capacity, refill_per_second, updated_at, last_allowed)
       VALUES ($1,$2,$3,$4::double precision - $5::double precision,$4::double precision,$6::double precision,$7::timestamptz,true)
       ON CONFLICT (app_id, policy_key, subject_hash) DO UPDATE SET
         tokens = CASE
           WHEN LEAST(EXCLUDED.capacity,
             social_rate_limit_buckets.tokens
             + GREATEST(0, EXTRACT(EPOCH FROM (EXCLUDED.updated_at - social_rate_limit_buckets.updated_at)))
               * social_rate_limit_buckets.refill_per_second
           ) >= ($4::double precision - EXCLUDED.tokens)
           THEN LEAST(EXCLUDED.capacity,
             social_rate_limit_buckets.tokens
             + GREATEST(0, EXTRACT(EPOCH FROM (EXCLUDED.updated_at - social_rate_limit_buckets.updated_at)))
               * social_rate_limit_buckets.refill_per_second
           ) - ($4::double precision - EXCLUDED.tokens)
           ELSE LEAST(EXCLUDED.capacity,
             social_rate_limit_buckets.tokens
             + GREATEST(0, EXTRACT(EPOCH FROM (EXCLUDED.updated_at - social_rate_limit_buckets.updated_at)))
               * social_rate_limit_buckets.refill_per_second
           )
         END,
         updated_at = CASE
           WHEN LEAST(EXCLUDED.capacity,
             social_rate_limit_buckets.tokens
             + GREATEST(0, EXTRACT(EPOCH FROM (EXCLUDED.updated_at - social_rate_limit_buckets.updated_at)))
               * social_rate_limit_buckets.refill_per_second
           ) >= ($4::double precision - EXCLUDED.tokens)
           THEN GREATEST(social_rate_limit_buckets.updated_at, EXCLUDED.updated_at)
           ELSE social_rate_limit_buckets.updated_at
         END,
         capacity = EXCLUDED.capacity,
         refill_per_second = EXCLUDED.refill_per_second,
         last_allowed = LEAST(EXCLUDED.capacity,
           social_rate_limit_buckets.tokens
           + GREATEST(0, EXTRACT(EPOCH FROM (EXCLUDED.updated_at - social_rate_limit_buckets.updated_at)))
             * social_rate_limit_buckets.refill_per_second
         ) >= ($4::double precision - EXCLUDED.tokens)
       RETURNING tokens, updated_at, last_allowed`,
      [input.appId, input.policyKey, input.subjectHash, input.capacity, input.cost, input.refillPerSecond, input.now],
    );
    const row = result.rows[0];
    if (!row) throw new Error("RATE_LIMIT_PERSISTENCE_FAILURE");
    return { tokens: Number(row.tokens), updatedAt: row.updated_at, allowed: row.last_allowed };
  }

  async prune(input: { readonly olderThan: Date; readonly limit?: number }): Promise<number> {
    const limit = input.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) {
      throw new TypeError("Rate limit prune limit must be between 1 and 10000.");
    }
    const result = await this.pool.query(
      `WITH expired AS (
         SELECT app_id, policy_key, subject_hash
         FROM social_rate_limit_buckets
         WHERE updated_at < $1
         ORDER BY updated_at
         FOR UPDATE SKIP LOCKED
         LIMIT $2
       )
       DELETE FROM social_rate_limit_buckets b
       USING expired e
       WHERE b.app_id=e.app_id AND b.policy_key=e.policy_key AND b.subject_hash=e.subject_hash`,
      [input.olderThan, limit],
    );
    return result.rowCount ?? 0;
  }
}
