import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

// This suite needs a dedicated database-admin connection because PostgreSQL
// only permits a superuser to SET SESSION AUTHORIZATION to another login role.
const adminDatabaseUrl = process.env.SOCIAL_CORE_ADMIN_DATABASE_URL;

test("PostgreSQL tenant security integration", { skip: !adminDatabaseUrl }, async (t) => {
  const pool = new Pool({ connectionString: adminDatabaseUrl, max: 2 });
  const suffix = randomUUID().replaceAll("-", "");
  const appA = `tenant-a-${suffix}`;
  const appB = `tenant-b-${suffix}`;
  const roleA = `sc_ta_${suffix.slice(0, 20)}`;
  const roleB = `sc_tb_${suffix.slice(0, 20)}`;
  const unmappedRole = `sc_tu_${suffix.slice(0, 20)}`;
  const globalUser = `tenant-global-${suffix}`;
  const accountA = `account-a-${suffix}`;
  const accountB = `account-b-${suffix}`;
  const consentId = `consent-${suffix}`;
  const externalIdentityA = `identity-a-${suffix}`;
  const externalIdentityB = `identity-b-${suffix}`;
  const auditIdA = `audit-a-${suffix}`;
  const auditIdB = `audit-b-${suffix}`;
  const now = new Date();

  const asTenant = async <T>(role: string, callback: (client: import("pg").PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL SESSION AUTHORIZATION "${role}"`);
      return await callback(client);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  // PostgreSQL marks the whole transaction as failed after a statement error.
  // Isolate each expected denial in a savepoint so subsequent assertions can run.
  const expectDenied = async (
    client: import("pg").PoolClient,
    sql: string,
    values: unknown[] = [],
  ): Promise<void> => {
    await client.query("SAVEPOINT expected_denial");
    let caught: unknown;
    try {
      await client.query(sql, values);
    } catch (error) {
      caught = error;
    }
    await client.query("ROLLBACK TO SAVEPOINT expected_denial");
    await client.query("RELEASE SAVEPOINT expected_denial");
    assert.ok(
      caught && typeof caught === "object" && "code" in caught && caught.code === "42501",
      "expected PostgreSQL insufficient_privilege (42501)",
    );
  };

  try {
    const privilege = await pool.query(
      "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
    );
    assert.equal(privilege.rows[0]?.rolsuper, true,
      "SOCIAL_CORE_ADMIN_DATABASE_URL must connect as a PostgreSQL superuser");

    await pool.query(
      "INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES " +
      "($1,$2,$2,'active',$4,$4),($3,$5,$5,'active',$4,$4)",
      [appA, `tenant-a-${suffix}`, appB, now, `tenant-b-${suffix}`],
    );

    for (const role of [roleA, roleB, unmappedRole]) {
      await pool.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
      const db = await pool.query("SELECT current_database() AS name");
      await pool.query(`GRANT CONNECT ON DATABASE "${db.rows[0].name}" TO "${role}"`);
      await pool.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
      await pool.query(
        `GRANT SELECT ON social_apps,social_app_accounts,social_consents,social_consent_audit,social_audit_events,social_audit_chain_heads,social_external_identities TO "${role}"`,
      );
      await pool.query(`GRANT INSERT,UPDATE ON social_app_accounts TO "${role}"`);
    }

    await pool.query(
      "INSERT INTO social_app_runtime_roles(role_name,app_id) VALUES ($1,$2),($3,$4)",
      [roleA, appA, roleB, appB],
    );

    await t.test("tenant login roles have restricted attributes", async () => {
      const result = await pool.query(
        "SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,rolcanlogin " +
        "FROM pg_roles WHERE rolname = ANY($1::name[]) ORDER BY rolname",
        [[roleA, roleB, unmappedRole]],
      );
      assert.equal(result.rows.length, 3);
      for (const role of result.rows) {
        assert.equal(role.rolsuper, false);
        assert.equal(role.rolcreatedb, false);
        assert.equal(role.rolcreaterole, false);
        assert.equal(role.rolbypassrls, false);
        assert.equal(role.rolcanlogin, true);
      }
    });
    await t.test("runtime login roles are not table owners and cannot bypass RLS", async () => {
      const ownership = await pool.query(
        "SELECT r.rolname, count(c.oid)::int AS owned_tables " +
        "FROM pg_roles r LEFT JOIN pg_class c ON c.relowner=r.oid AND c.relkind IN ('r','p') " +
        "WHERE r.rolname = ANY($1::name[]) GROUP BY r.rolname ORDER BY r.rolname",
        [[roleA, roleB, unmappedRole]],
      );
      assert.equal(ownership.rows.length, 3);
      for (const role of ownership.rows) {
        assert.equal(Number(role.owned_tables), 0, `${role.rolname} must not own application tables`);
      }
      const bypass = await pool.query(
        "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ANY($1::name[])",
        [[roleA, roleB, unmappedRole]],
      );
      for (const role of bypass.rows) {
        assert.equal(role.rolsuper, false);
        assert.equal(role.rolbypassrls, false);
      }
    });

    await t.test("every RLS-enabled table is forced, including tables without tenant grants", async () => {
      const result = await pool.query(
        "SELECT n.nspname, c.relname, c.relforcerowsecurity " +
        "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
        "WHERE c.relkind IN ('r','p') AND c.relrowsecurity=true " +
        "AND n.nspname NOT IN ('pg_catalog','information_schema') " +
        "ORDER BY n.nspname,c.relname",
      );
      assert.ok(result.rows.length > 0, "expected RLS-protected application tables");
      for (const table of result.rows) {
        assert.equal(table.relforcerowsecurity, true,
          `${table.nspname}.${table.relname} must FORCE ROW LEVEL SECURITY`);
      }
    });

    await pool.query(
      "INSERT INTO social_global_identities(global_user_id,created_at) VALUES ($1,$2)",
      [globalUser, now],
    );
    await pool.query(
      "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES ($1,$2),($3,$4)",
      [appA, accountA, appB, accountB],
    );
    await pool.query(
      "INSERT INTO social_external_identities(identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) " +
      "VALUES ($1,$2,$3,'telegram','https://telegram.org',$4,$6),($5,$7,$8,'telegram','https://telegram.org',$9,$6)",
      [externalIdentityA, appA, accountA, `subject-a-${suffix}`, externalIdentityB, now, appB, accountB, `subject-b-${suffix}`],
    );
    await pool.query(
      "INSERT INTO social_consents(id,global_user_id,source_app_id,target_app_id,permission,granted_at,policy_version) " +
      "VALUES ($1,$2,$3,$4,'profile.display_name',$5,'tenant-test-v1')",
      [consentId, globalUser, appA, appB, now],
    );
    await pool.query(
      "INSERT INTO social_consent_audit(event_type,consent_id,global_user_id,source_app_id,target_app_id,permission,policy_version,occurred_at) " +
      "VALUES ('consent.granted',$1,$2,$3,$4,'profile.display_name','tenant-test-v1',$5)",
      [consentId, globalUser, appA, appB, now],
    );
    for (const [id, appId] of [[auditIdA, appA], [auditIdB, appB]]) {
      await pool.query(
        "INSERT INTO social_audit_events(id,app_id,sequence,actor_type,actor_id,action,resource_type,outcome,correlation_id,metadata,occurred_at,previous_hash,event_hash) " +
        "VALUES ($1,$2,1,'system','tenant-test','tenant.test','test','success',$3,'{}',$4,$5,$6)",
        [id, appId, id, now, "0".repeat(64), "1".repeat(64)],
      );
      await pool.query(
        "INSERT INTO social_audit_chain_heads(app_id,sequence,last_hash) VALUES ($1,1,$2)",
        [appId, "1".repeat(64)],
      );
    }

    await t.test("tenant account and audit visibility is isolated; consent scope is explicit", async () => {
      const resultA = await asTenant(roleA, async (client) => ({
        app: await client.query("SELECT app_id FROM social_apps ORDER BY app_id"),
        accounts: await client.query("SELECT app_id,app_user_id FROM social_app_accounts ORDER BY app_id"),
        events: await client.query("SELECT id,app_id FROM social_audit_events"),
        externalIdentities: await client.query("SELECT identity_id,app_id FROM social_external_identities"),
        consents: await client.query("SELECT id,source_app_id,target_app_id FROM social_consents"),
        consentAudit: await client.query("SELECT consent_id FROM social_consent_audit"),
        currentApp: await client.query("SELECT social_current_app_id() AS app_id"),
      }));
      assert.deepEqual(resultA.app.rows.map((r) => r.app_id), [appA]);
      assert.deepEqual(resultA.accounts.rows.map((r) => r.app_user_id), [accountA]);
      assert.deepEqual(resultA.events.rows.map((r) => r.id), [auditIdA]);
      assert.deepEqual(resultA.externalIdentities.rows.map((r) => r.identity_id), [externalIdentityA]);
      assert.equal(resultA.currentApp.rows[0].app_id, appA);
      // Consent metadata is intentionally visible to both participating apps.
      assert.deepEqual(resultA.consents.rows.map((r) => r.id), [consentId]);
      assert.equal(resultA.consentAudit.rows.length, 1);

      const resultB = await asTenant(roleB, async (client) => ({
        app: await client.query("SELECT app_id FROM social_apps"),
        accounts: await client.query("SELECT app_id,app_user_id FROM social_app_accounts"),
        events: await client.query("SELECT id,app_id FROM social_audit_events"),
        externalIdentities: await client.query("SELECT identity_id,app_id FROM social_external_identities"),
        currentApp: await client.query("SELECT social_current_app_id() AS app_id"),
      }));
      assert.deepEqual(resultB.app.rows.map((r) => r.app_id), [appB]);
      assert.deepEqual(resultB.accounts.rows.map((r) => r.app_user_id), [accountB]);
      assert.deepEqual(resultB.events.rows.map((r) => r.id), [auditIdB]);
      assert.deepEqual(resultB.externalIdentities.rows.map((r) => r.identity_id), [externalIdentityB]);
      assert.equal(resultB.currentApp.rows[0].app_id, appB);
    });

    await t.test("every tenant-granted table has row-level security and a policy", async () => {
      const result = await pool.query(
        "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, count(p.policyname)::int AS policy_count " +
        "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
        "LEFT JOIN pg_policies p ON p.schemaname=n.nspname AND p.tablename=c.relname " +
        "WHERE n.nspname='public' AND c.relkind='r' " +
        "AND (has_table_privilege($1,c.oid,'SELECT') OR " +
        "has_table_privilege($1,c.oid,'INSERT') OR has_table_privilege($1,c.oid,'UPDATE')) " +
        "GROUP BY c.relname,c.relrowsecurity,c.relforcerowsecurity ORDER BY c.relname",
        [roleA],
      );
      assert.ok(result.rows.length > 0, "tenant role must have explicitly granted tables");
      for (const table of result.rows) {
        assert.equal(table.relrowsecurity, true, `${table.relname} must enable RLS`);
        assert.equal(table.relforcerowsecurity, true, `${table.relname} must FORCE RLS for table owners`);
        assert.ok(table.policy_count > 0, `${table.relname} must define an explicit tenant policy`);
      }
    });

    await t.test("tenant identity cannot be changed through caller-controlled settings", async () => {
      const result = await asTenant(roleA, async (client) => {
        await client.query("SELECT set_config('app.current_id', $1, true)", [appB]);
        const mapped = await client.query("SELECT social_current_app_id() AS app_id");
        const visible = await client.query("SELECT app_id FROM social_apps");
        return { mapped: mapped.rows[0].app_id, visible: visible.rows.map(row => row.app_id) };
      });
      assert.equal(result.mapped, appA);
      assert.deepEqual(result.visible, [appA]);
    });

    await t.test("unmapped login role sees no tenant rows", async () => {
      const result = await asTenant(unmappedRole, async (client) => ({
        currentApp: await client.query("SELECT social_current_app_id() AS app_id"),
        apps: await client.query("SELECT app_id FROM social_apps"),
        accounts: await client.query("SELECT app_id,app_user_id FROM social_app_accounts"),
      }));
      assert.equal(result.currentApp.rows[0].app_id, null);
      assert.equal(result.apps.rowCount, 0);
      assert.equal(result.accounts.rowCount, 0);
    });

    await t.test("rate-limit buckets enforce default-deny row security", async () => {
      const policy = await pool.query(
        "SELECT c.relrowsecurity, c.relforcerowsecurity, " +
        "has_table_privilege($1, c.oid, 'SELECT') AS tenant_can_select, " +
        "(SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policy_count " +
        "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
        "WHERE n.nspname='public' AND c.relname='social_rate_limit_buckets'",
        [roleA],
      );
      assert.equal(policy.rows.length, 1);
      assert.equal(policy.rows[0].relrowsecurity, true);
      assert.equal(policy.rows[0].tenant_can_select, false);
      assert.equal(policy.rows[0].policy_count, 0);
    });

    await t.test("tenant role cannot access global identity or operational tables", async () => {
      await asTenant(roleA, async (client) => {
        await expectDenied(client, "SELECT global_user_id FROM social_global_identities");
        await expectDenied(client, "SELECT * FROM social_identity_link_audit");
        await expectDenied(client, "SELECT * FROM social_telegram_initdata_replays");
        await expectDenied(client, "SELECT * FROM social_notification_outbox");
        await expectDenied(client, "SELECT * FROM social_rate_limit_buckets");
        await expectDenied(client, "UPDATE social_app_runtime_roles SET app_id=$1 WHERE role_name=$2", [appB, roleA]);
      });
    });

    await t.test("tenant cannot assign or change global_user_id", async () => {
      await asTenant(roleA, async (client) => {
        await expectDenied(
          client,
          "UPDATE social_app_accounts SET global_user_id=$1 WHERE app_id=$2 AND app_user_id=$3",
          [globalUser, appA, accountA],
        );
        await expectDenied(
          client,
          "INSERT INTO social_app_accounts(app_id,app_user_id,global_user_id) VALUES ($1,$2,$3)",
          [appA, `forged-${suffix}`, globalUser],
        );
        const unchanged = await client.query(
          "SELECT global_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=$2",
          [appA, accountA],
        );
        assert.equal(unchanged.rows[0].global_user_id, null);
      });
    });

    await t.test("tenant cannot write consent or audit records", async () => {
      await asTenant(roleA, async (client) => {
        await expectDenied(
          client,
          "UPDATE social_consents SET policy_version='tampered' WHERE id=$1",
          [consentId],
        );
        await expectDenied(
          client,
          "UPDATE social_consent_audit SET policy_version='tampered' WHERE consent_id=$1",
          [consentId],
        );
        await expectDenied(
          client,
          "UPDATE social_audit_events SET action='tampered' WHERE id=$1",
          [auditIdA],
        );
      });
    });
  } finally {
    await pool.query("DELETE FROM social_app_runtime_roles WHERE role_name IN ($1,$2)", [roleA, roleB]).catch(() => undefined);
    await pool.query("DROP OWNED BY " + `"${roleA}"`).catch(() => undefined);
    await pool.query(`DROP ROLE IF EXISTS "${roleA}"`).catch(() => undefined);
    await pool.query("DROP OWNED BY " + `"${roleB}"`).catch(() => undefined);
    await pool.query(`DROP ROLE IF EXISTS "${roleB}"`).catch(() => undefined);
    await pool.query("DROP OWNED BY " + `"${unmappedRole}"`).catch(() => undefined);
    await pool.query(`DROP ROLE IF EXISTS "${unmappedRole}"`).catch(() => undefined);
    await pool.end();
  }
});
