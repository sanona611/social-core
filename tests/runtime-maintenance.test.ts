import test from "node:test";
import assert from "node:assert/strict";
import { SocialCoreMaintenance } from "../src/runtime/maintenance.js";
import type { PostgresPresencePersistence } from "../src/postgres/presence.persistence.js";
import type { PostgresRateLimitPersistence } from "../src/postgres/rate-limit.persistence.js";
import type { PostgresPersistence } from "../src/postgres/postgres.persistence.js";

function createMaintenance(now: () => Date, prune: (input: { now: Date }) => Promise<number>) {
  const presence = { pruneExpiredLeases: prune } as unknown as PostgresPresencePersistence;
  const rateLimits = { prune: async () => 0 } as unknown as PostgresRateLimitPersistence;
  const security = { pruneExpiredSecurityArtifacts: async () => ({ credentialNoncesDeleted: 0, telegramReplaysDeleted: 0 }) } as unknown as Pick<PostgresPersistence, "pruneExpiredSecurityArtifacts">;
  return new SocialCoreMaintenance(presence, rateLimits, security, now);
}

test("maintenance rejects a non-function injected clock during construction", () => {
  assert.throws(() => createMaintenance(null as unknown as () => Date, async () => 0), /clock must be a function/i);
});

test("maintenance rejects an invalid clock value before persistence", async () => {
  let calls = 0;
  const maintenance = createMaintenance(() => new Date(Number.NaN), async () => { calls += 1; return 0; });
  await assert.rejects(maintenance.prunePresence(), /clock must return a valid date/i);
  assert.equal(calls, 0);
});

test("maintenance passes a cloned timestamp to persistence", async () => {
  const supplied = new Date("2026-12-17T12:00:00.000Z");
  let persisted: Date | undefined;
  const maintenance = createMaintenance(() => supplied, async ({ now }) => { persisted = now; return 1; });
  assert.equal(await maintenance.prunePresence(), 1);
  assert.ok(persisted instanceof Date);
  assert.notEqual(persisted, supplied);
  assert.equal(persisted?.getTime(), supplied.getTime());
});
