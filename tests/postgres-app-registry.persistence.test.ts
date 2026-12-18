import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { PostgresAppRegistryPersistence } from "../src/postgres/app-registry.persistence.js";
import type { AppId } from "../src/identity/identity.types.js";

test("app registry persistence routes every query through its injected control-plane pool", async () => {
  const calls: string[] = [];
  const pool = {
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;
  const persistence = new PostgresAppRegistryPersistence(pool);
  const appId = "control-app" as AppId;
  await persistence.findById(appId);
  await persistence.findBySlug("control-app");
  await persistence.list();
  assert.equal(calls.length, 3);
  assert.match(calls[0]!, /social_apps/);
  assert.match(calls[1]!, /social_apps/);
  assert.match(calls[2]!, /social_apps/);
});

test("app registry translates unique violations without hiding unrelated database errors", async () => {
  const conflict = Object.assign(new Error("duplicate"), { code: "23505" });
  const pool = {
    query: async () => { throw conflict; },
  } as unknown as Pool;
  const persistence = new PostgresAppRegistryPersistence(pool);
  const now = new Date();
  await assert.rejects(
    persistence.create({
      appId: "duplicate" as AppId, slug: "duplicate", displayName: "Duplicate",
      status: "active", createdAt: now, updatedAt: now,
    }),
    { code: "APP_REGISTRY_CONFLICT" },
  );
});
