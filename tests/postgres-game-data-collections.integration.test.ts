import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresGameDataSchemaPersistence } from "../src/postgres/game-data-schema.persistence.js";
import { PostgresGameDataCollectionPersistence } from "../src/postgres/game-data-collection.persistence.js";
import { GameDataSchemaService } from "../src/game-data/game-data-schema.service.js";
import { GameDataCollectionService } from "../src/game-data/game-data-collection.service.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl = process.env.SOCIAL_CORE_ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

test("PostgreSQL Game Data collections enforce schema, concurrency, pagination, and tenant RLS", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const suffix = randomUUID().replaceAll("-", "");
  const appA = `collection-a-${suffix}` as AppId;
  const appB = `collection-b-${suffix}` as AppId;
  const user = `collection-player-${suffix}` as AppUserId;
  const role = `sc_gc_${suffix.slice(0, 20)}`;
  const now = new Date();
  const schemaStore = new PostgresGameDataSchemaPersistence(pool);
  const schemaService = new GameDataSchemaService(schemaStore, { capabilities });
  const collectionStore = new PostgresGameDataCollectionPersistence(pool);
  const collectionService = new GameDataCollectionService(collectionStore, schemaService, capabilities);

  try {
    await pool.query(
      `INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at)
       VALUES ($1,$2,$2,'active',$4,$4),($3,$5,$5,'active',$4,$4)`,
      [appA, `collection-a-${suffix}`, appB, now, `collection-b-${suffix}`],
    );
    await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$3),($2,$3)", [appA, appB, user]);

    for (const appId of [appA, appB]) {
      await schemaService.registerSchema({
        appId, collection: "inventory", version: 1,
        schema: { type: "object", properties: { coins: { type: "integer", minimum: 0 } }, required: ["coins"], additionalProperties: false },
      });
      await collectionService.put({
        appId, appUserId: user, collection: "inventory", documentId: "main",
        schemaVersion: 1, data: { coins: appId === appA ? 10 : 20 }, expectedVersion: 0,
      });
    }

    await assert.rejects(
      () => schemaService.registerSchema({ appId: appA, collection: "inventory", version: 1, schema: { type: "object" } }),
      { code: "GAME_DATA_SCHEMA_VERSION_CONFLICT" },
    );

    const changed = await collectionService.put({
      appId: appA, appUserId: user, collection: "inventory", documentId: "main",
      schemaVersion: 1, data: { coins: 11 }, expectedVersion: 1,
    });
    assert.equal(changed.version, 2);
    await collectionService.declareQueryIndex({ appId: appA, collection: "inventory", schemaVersion: 1, field: "coins" });
    const queried = await collectionService.query({
      appId: appA, appUserId: user, collection: "inventory", schemaVersion: 1,
      field: "coins", equals: 11, limit: 10,
    });
    assert.ok(queried.items.some(row => row.documentId === "main" && row.data.coins === 11));
    await assert.rejects(() => collectionService.query({
      appId: appB, appUserId: user, collection: "inventory", schemaVersion: 1,
      field: "coins", equals: 20,
    }), { code: "INVALID_GAME_DATA_COLLECTION_INPUT" });
    await assert.rejects(() => collectionService.put({
      appId: appA, appUserId: user, collection: "inventory", documentId: "main",
      schemaVersion: 1, data: { coins: 12 }, expectedVersion: 1,
    }), { code: "GAME_DATA_COLLECTION_CONFLICT" });

    for (const documentId of ["a", "b", "c"]) {
      await collectionService.put({
        appId: appA, appUserId: user, collection: "inventory", documentId,
        schemaVersion: 1, data: { coins: 1 }, expectedVersion: 0,
      });
    }
    const page = await collectionService.list({ appId: appA, appUserId: user, collection: "inventory", limit: 2 });
    assert.equal(page.items.length, 2);
    assert.ok(page.nextCursor);

    await pool.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
    const db = await pool.query("SELECT current_database() AS name");
    await pool.query(`GRANT CONNECT ON DATABASE "${db.rows[0].name}" TO "${role}"`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await pool.query(`GRANT SELECT, INSERT ON social_game_data_schema_versions TO "${role}"`);
    await pool.query(`GRANT SELECT ON social_game_data_collection_query_indexes TO "${role}"`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE ON social_game_data_collection_documents TO "${role}"`);
    await pool.query("INSERT INTO social_app_runtime_roles(role_name,app_id) VALUES($1,$2)", [role, appA]);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET SESSION AUTHORIZATION "${role}"`);
      const scope = await client.query("SELECT social_current_app_id() AS app_id");
      assert.equal(scope.rows[0].app_id, appA);
      const schemas = await client.query("SELECT app_id FROM social_game_data_schema_versions WHERE collection_name='inventory'");
      assert.ok(schemas.rows.length >= 1);
      assert.ok(schemas.rows.every(row => row.app_id === appA));
      const indexes = await client.query("SELECT app_id, field_name FROM social_game_data_collection_query_indexes WHERE collection_name='inventory'");
      assert.ok(indexes.rows.length >= 1);
      assert.ok(indexes.rows.every(row => row.app_id === appA && row.field_name === "coins"));
      const docs = await client.query("SELECT app_id, data FROM social_game_data_collection_documents WHERE app_user_id=$1", [user]);
      assert.ok(docs.rows.length >= 1);
      assert.ok(docs.rows.every(row => row.app_id === appA));

      await client.query("SAVEPOINT cross_tenant_write");
      let denied: unknown;
      try {
        await client.query(
          `INSERT INTO social_game_data_collection_documents(app_id,app_user_id,collection_name,document_id,schema_version,data)
           VALUES($1,$2,'inventory','forbidden',1,'{"coins":99}'::jsonb)`,
          [appB, user],
        );
      } catch (error) { denied = error; }
      await client.query("ROLLBACK TO SAVEPOINT cross_tenant_write");
      await client.query("RELEASE SAVEPOINT cross_tenant_write");
      assert.ok(denied && typeof denied === "object" && "code" in denied && denied.code === "42501");
    } finally {
      try { await client.query("ROLLBACK"); } catch {}
      try { await client.query("RESET SESSION AUTHORIZATION"); } catch {}
      client.release();
    }
  } finally {
    await pool.query("DELETE FROM social_app_runtime_roles WHERE role_name=$1", [role]);
    await pool.query("DELETE FROM social_game_data_collection_documents WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query("ALTER TABLE social_game_data_collection_query_indexes DISABLE TRIGGER social_game_data_query_indexes_immutable");
    try {
      await pool.query("DELETE FROM social_game_data_collection_query_indexes WHERE app_id IN ($1,$2)", [appA, appB]);
    } finally {
      await pool.query("ALTER TABLE social_game_data_collection_query_indexes ENABLE TRIGGER social_game_data_query_indexes_immutable");
    }
    await pool.query("ALTER TABLE social_game_data_schema_versions DISABLE TRIGGER social_game_data_schema_versions_immutable");
    try {
      await pool.query("DELETE FROM social_game_data_schema_versions WHERE app_id IN ($1,$2)", [appA, appB]);
    } finally {
      await pool.query("ALTER TABLE social_game_data_schema_versions ENABLE TRIGGER social_game_data_schema_versions_immutable");
    }
    await pool.query("DELETE FROM social_app_accounts WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query("DELETE FROM social_apps WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query(`REVOKE ALL PRIVILEGES ON TABLE social_game_data_schema_versions, social_game_data_collection_documents, social_game_data_collection_query_indexes FROM "${role}"`);
    await pool.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM "${role}"`);
    const db = await pool.query("SELECT current_database() AS name");
    await pool.query(`REVOKE CONNECT ON DATABASE "${db.rows[0].name}" FROM "${role}"`);
    await pool.query(`DROP ROLE IF EXISTS "${role}"`);
    await pool.end();
  }
});
