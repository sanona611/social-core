import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresAppRegistryPersistence } from "../src/postgres/app-registry.persistence.js";
import { PostgresRateLimitPersistence } from "../src/postgres/rate-limit.persistence.js";
import { RateLimitService } from "../src/rate-limit/rate-limit.service.js";
import type { AppId } from "../src/identity/identity.types.js";

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL distributed rate limiting integration", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 20 });
  const apps = new PostgresAppRegistryPersistence(pool);
  const persistence = new PostgresRateLimitPersistence(pool);
  const service = new RateLimitService(persistence);
  const suffix = randomUUID().replaceAll("-", "");
  const appA = `rate-a-${suffix}` as AppId;
  const appB = `rate-b-${suffix}` as AppId;
  const now = new Date();
  const register = async (appId: AppId): Promise<void> => {
    await apps.create({
      appId, slug: appId, displayName: appId, status: "active",
      createdAt: now, updatedAt: now,
    });
  };

  try {
    await register(appA);
    await register(appB);
    const policy = { key: "integration.concurrent", capacity: 7, refillPerSecond: 2 };
    const attempts = await Promise.all(Array.from({ length: 25 }, () =>
      service.consume({ appId: appA, policy, subject: "user:shared", now }),
    ));
    assert.equal(attempts.filter((item) => item.allowed).length, 7);
    assert.equal(attempts.filter((item) => !item.allowed).length, 18);
    assert.equal(Math.min(...attempts.map((item) => item.remaining)), 0);

    const denied = await service.consume({ appId: appA, policy, subject: "user:shared", now });
    assert.equal(denied.allowed, false);
    assert.equal(denied.retryAfterSeconds, 1);

    const isolated = await service.consume({ appId: appB, policy, subject: "user:shared", now });
    assert.equal(isolated.allowed, true);
    assert.equal(isolated.remaining, 6);

    const refilled = await service.consume({
      appId: appA, policy, subject: "user:shared", now: new Date(now.getTime() + 1_000),
    });
    assert.equal(refilled.allowed, true);
    assert.equal(refilled.remaining, 1);

    // Older concurrent requests must not move the refill clock backwards.
    const monotonicPolicy = { key: "integration.monotonic", capacity: 3, refillPerSecond: 1 };
    const later = new Date(now.getTime() + 10_000);
    const first = await service.consume({ appId: appA, policy: monotonicPolicy, subject: "out-of-order", now: later });
    assert.equal(first.remaining, 2);
    const outOfOrder = await service.consume({
      appId: appA, policy: monotonicPolicy, subject: "out-of-order", now,
    });
    assert.equal(outOfOrder.allowed, true);
    assert.equal(outOfOrder.remaining, 1);
    const afterOutOfOrder = await service.consume({
      appId: appA, policy: monotonicPolicy, subject: "out-of-order",
      now: new Date(later.getTime() + 1_000),
    });
    assert.equal(afterOutOfOrder.allowed, true);
    assert.equal(afterOutOfOrder.remaining, 1);

    const pruned = await persistence.prune({ olderThan: new Date(now.getTime() + 2_000), limit: 10 });
    assert.equal(pruned, 2);
    const rows = await pool.query(
      "SELECT policy_key, updated_at FROM social_rate_limit_buckets WHERE app_id = ANY($1::varchar[])",
      [[appA, appB]],
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].policy_key, monotonicPolicy.key);
    assert.equal(new Date(rows.rows[0].updated_at).getTime(), later.getTime() + 1_000);
  } finally {
    await pool.query("DELETE FROM social_apps WHERE app_id = ANY($1::varchar[])", [[appA, appB]]);
    await pool.end();
  }
});
