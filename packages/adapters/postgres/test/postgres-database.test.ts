import { test } from "node:test";
import { deepEqual, equal, rejects } from "node:assert/strict";
import type { Pool, PoolClient } from "pg";
import { PostgresDatabase } from "../src/index.js";

class FakeClient {
  readonly calls: Array<{ text: string; values?: unknown[] }> = [];
  released = 0;
  releaseError: Error | boolean | undefined;
  failRollback = false;

  async query(text: string, values?: unknown[]) {
    this.calls.push(values === undefined ? { text } : { text, values });
    if (text === "ROLLBACK" && this.failRollback) throw new Error("rollback failed");
    return { rows: [{ ok: true }], rowCount: 1 };
  }

  release(error?: Error | boolean) {
    this.released += 1;
    this.releaseError = error;
  }
}

class FakePool {
  readonly client = new FakeClient();
  ended = 0;
  async connect() { return this.client; }
  async end() { this.ended += 1; }
}

function createDatabase(pool: FakePool): PostgresDatabase {
  return new PostgresDatabase({ pool: pool as unknown as Pool });
}

test("binds app scope before executing tenant work and commits", async () => {
  const pool = new FakePool();
  const database = createDatabase(pool);
  const result = await database.transaction("app-alpha", async (tx) => {
    equal(tx.appId, "app-alpha");
    const queryResult = await tx.query<{ ok: boolean }>({ text: "SELECT $1::text AS app_id", values: ["app-alpha"] });
    equal(queryResult.rows[0]?.ok, true);
    return "done";
  });
  equal(result, "done");
  deepEqual(pool.client.calls.map((call) => call.text), [
    "BEGIN ISOLATION LEVEL READ COMMITTED",
    "SELECT set_config('social.app_id', $1, true)",
    "SELECT $1::text AS app_id",
    "COMMIT",
  ]);
  deepEqual(pool.client.calls[1]?.values, ["app-alpha"]);
  equal(pool.client.released, 1);
});

test("rolls back failed work and releases the client", async () => {
  const pool = new FakePool();
  const database = createDatabase(pool);
  await rejects(database.transaction("app-alpha", async () => { throw new Error("work failed"); }), /work failed/);
  equal(pool.client.calls.at(-1)?.text, "ROLLBACK");
  equal(pool.client.released, 1);
});

test("marks a client broken when rollback fails and releases it only once", async () => {
  const pool = new FakePool();
  pool.client.failRollback = true;
  const database = createDatabase(pool);
  await rejects(database.transaction("app-alpha", async () => { throw new Error("work failed"); }), /work failed/);
  equal(pool.client.released, 1);
  equal(pool.client.releaseError instanceof Error, true);
});

test("rejects missing tenant scope before acquiring a connection", async () => {
  const pool = new FakePool();
  const database = createDatabase(pool);
  await rejects(database.transaction("  ", async () => undefined), /non-empty trusted appId/);
  equal(pool.client.calls.length, 0);
});

test("supports configured isolation and read-only transactions", async () => {
  const pool = new FakePool();
  const database = createDatabase(pool);
  await database.transaction("app-beta", async () => undefined, {
    isolationLevel: "serializable",
    readOnly: true,
  });
  equal(pool.client.calls[0]?.text, "BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
});

test("does not close a host-owned injected pool", async () => {
  const pool = new FakePool();
  const database = createDatabase(pool);
  await database.close();
  equal(pool.ended, 0);
});
