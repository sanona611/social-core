import { test } from "node:test";
import { deepEqual, equal, match, rejects } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { PostgresDatabase } from "../src/postgres-database.js";
import { PostgresMigrationManager } from "../src/migrations.js";
import { INITIAL_POSTGRES_MIGRATIONS } from "../src/initial-migrations.js";

const connectionString = process.env.POSTGRES_TEST_URL;

test("PostgreSQL RLS isolates apps and clears tenant context on pooled connection reuse", {
  skip: !connectionString,
}, async () => {
  const adminPool = new Pool({ connectionString, max: 2 });
  const appPool = new Pool({
    connectionString,
    max: 1,
    options: "-c role=socialcore_app",
  });
  const database = new PostgresDatabase({ pool: appPool });

  try {
    const manager = new PostgresMigrationManager(adminPool);
    const migration = INITIAL_POSTGRES_MIGRATIONS[0]!;
    const migrationFile = readFileSync(new URL("../../migrations/001_initial_schema.sql", import.meta.url), "utf8");
    equal(migration.sql.trim(), migrationFile.trim());

    const avatarMigration = INITIAL_POSTGRES_MIGRATIONS[1]!;
    const avatarMigrationFile = readFileSync(new URL("../../migrations/002_profile_avatar_key.sql", import.meta.url), "utf8");
    equal(avatarMigration.sql.trim(), avatarMigrationFile.trim());

    const friendshipsMigration = INITIAL_POSTGRES_MIGRATIONS[2]!;
    const friendshipsMigrationFile = readFileSync(new URL("../../migrations/003_friendships_and_blocks.sql", import.meta.url), "utf8");
    equal(friendshipsMigration.sql.trim(), friendshipsMigrationFile.trim());

    const notificationsMigration = INITIAL_POSTGRES_MIGRATIONS[3]!;
    const notificationsMigrationFile = readFileSync(new URL("../../migrations/004_notifications.sql", import.meta.url), "utf8");
    equal(notificationsMigration.sql.trim(), notificationsMigrationFile.trim());

    const messagingMigration = INITIAL_POSTGRES_MIGRATIONS[4]!;
    const messagingMigrationFile = readFileSync(new URL("../../migrations/005_messaging.sql", import.meta.url), "utf8");
    equal(messagingMigration.sql.trim(), messagingMigrationFile.trim());

    const activityMigration = INITIAL_POSTGRES_MIGRATIONS[5]!;
    const activityMigrationFile = readFileSync(new URL("../../migrations/006_activity_feed.sql", import.meta.url), "utf8");
    equal(activityMigration.sql.trim(), activityMigrationFile.trim());

    const discoveryMigration = INITIAL_POSTGRES_MIGRATIONS[6]!;
    const discoveryMigrationFile = readFileSync(new URL("../../migrations/007_profile_discoverability.sql", import.meta.url), "utf8");
    equal(discoveryMigration.sql.trim(), discoveryMigrationFile.trim());

    const applied = await manager.migrate(INITIAL_POSTGRES_MIGRATIONS);
    deepEqual(applied, { applied: [1, 2, 3, 4, 5, 6, 7], pending: [] });
    deepEqual(await manager.status(INITIAL_POSTGRES_MIGRATIONS), { applied: [1, 2, 3, 4, 5, 6, 7], pending: [] });

    await adminPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'socialcore_app') THEN
          CREATE ROLE socialcore_app NOLOGIN;
        END IF;
      END
      $$;
    `);
    await adminPool.query("GRANT socialcore_app TO CURRENT_USER");
    await adminPool.query("GRANT USAGE ON SCHEMA public TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE ON public.social_profiles TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_friendships TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_user_blocks TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_notifications TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_conversations TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_messages TO socialcore_app");
    await adminPool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_activity_events TO socialcore_app");

    await database.transaction("app-alpha", async (tx) => {
      await tx.query({
        text: "INSERT INTO public.social_profiles(app_id,user_id,display_name) VALUES($1,$2,$3)",
        values: [tx.appId, "same-user", "Alpha profile"],
      });
    });

    await database.transaction("app-beta", async (tx) => {
      await tx.query({
        text: "INSERT INTO public.social_profiles(app_id,user_id,display_name) VALUES($1,$2,$3)",
        values: [tx.appId, "same-user", "Beta profile"],
      });

      const visible = await tx.query<{ app_id: string; display_name: string }>({
        text: "SELECT app_id, display_name FROM public.social_profiles ORDER BY app_id",
      });
      deepEqual(visible.rows, [{ app_id: "app-beta", display_name: "Beta profile" }]);

      await rejects(
        tx.query({
          text: "INSERT INTO public.social_profiles(app_id,user_id,display_name) VALUES($1,$2,$3)",
          values: ["app-alpha", "injected-user", "cross-tenant write"],
        }),
        (error: unknown) => {
          match(error instanceof Error ? error.message : String(error), /row-level security policy/i);
          return true;
        },
      );
    });

    await database.transaction("app-alpha", async (tx) => {
      await tx.query({
        text: "INSERT INTO public.social_friendships(app_id,request_id,requester_id,addressee_id,status) VALUES($1,$2,$3,$4,'pending')",
        values: [tx.appId, "alpha-request", "alice", "bob"],
      });
      await tx.query({
        text: "INSERT INTO public.social_user_blocks(app_id,blocker_id,blocked_id) VALUES($1,$2,$3)",
        values: [tx.appId, "alice", "mallory"],
      });
      await tx.query({
        text: "INSERT INTO public.social_notifications(app_id,notification_id,recipient_user_id,actor_user_id,type,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        values: [tx.appId, "alpha-notification", "bob", "alice", "friend.request", "{}"],
      });
    });

    await database.transaction("app-alpha", async (tx) => {
      await tx.query({
        text: "INSERT INTO public.social_activity_events(app_id,event_id,actor_user_id,event_type,payload,idempotency_key) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
        values: [tx.appId, "alpha-event", "alice", "game.level.completed", "{}", "event-key"],
      });
    });

    await database.transaction("app-alpha", async (tx) => {
      await tx.query({
        text: "INSERT INTO public.social_conversations(app_id,conversation_id,participant_low,participant_high) VALUES($1,$2,$3,$4)",
        values: [tx.appId, "alpha-conversation", "alice", "bob"],
      });
      await tx.query({
        text: "INSERT INTO public.social_messages(app_id,message_id,conversation_id,sender_id,recipient_id,body,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7)",
        values: [tx.appId, "alpha-message", "alpha-conversation", "alice", "bob", "hello", "alpha-key"],
      });
    });

    await database.transaction("app-beta", async (tx) => {
      const conversations = await tx.query<{ app_id: string }>({ text: "SELECT app_id FROM public.social_conversations" });
      const messages = await tx.query<{ app_id: string }>({ text: "SELECT app_id FROM public.social_messages" });
      const activities = await tx.query<{ app_id: string }>({ text: "SELECT app_id FROM public.social_activity_events" });
      deepEqual(conversations.rows, []);
      deepEqual(messages.rows, []);
      deepEqual(activities.rows, []);
      const friendships = await tx.query<{ app_id: string }>({
        text: "SELECT app_id FROM public.social_friendships",
      });
      const blocks = await tx.query<{ app_id: string }>({ text: "SELECT app_id FROM public.social_user_blocks" });
      const notifications = await tx.query<{ app_id: string }>({ text: "SELECT app_id FROM public.social_notifications" });
      deepEqual(friendships.rows, []);
      deepEqual(blocks.rows, []);
      deepEqual(notifications.rows, []);
    }, { readOnly: true });

    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_friendships(app_id,request_id,requester_id,addressee_id,status) VALUES($1,$2,$3,$4,'pending')",
        values: ["app-alpha", "injected-request", "mallory", "eve"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_user_blocks(app_id,blocker_id,blocked_id) VALUES($1,$2,$3)",
        values: ["app-alpha", "mallory", "eve"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_conversations(app_id,conversation_id,participant_low,participant_high) VALUES($1,$2,$3,$4)",
        values: ["app-alpha", "injected-conversation", "eve", "mallory"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_messages(app_id,message_id,conversation_id,sender_id,recipient_id,body,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7)",
        values: ["app-alpha", "injected-message", "alpha-conversation", "alice", "bob", "nope", "injected-key"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_conversations(app_id,conversation_id,participant_low,participant_high) VALUES($1,$2,$3,$4)",
        values: ["app-alpha", "injected-conversation", "eve", "mallory"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_messages(app_id,message_id,conversation_id,sender_id,recipient_id,body,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7)",
        values: ["app-alpha", "injected-message", "alpha-conversation", "alice", "bob", "nope", "injected-key"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_activity_events(app_id,event_id,actor_user_id,event_type,payload,idempotency_key) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
        values: ["app-alpha", "injected-event", "alice", "game.level", "{}", "injected"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );
    await rejects(
      database.transaction("app-beta", (tx) => tx.query({
        text: "INSERT INTO public.social_notifications(app_id,notification_id,recipient_user_id,type,payload) VALUES($1,$2,$3,$4,$5::jsonb)",
        values: ["app-alpha", "injected-notification", "eve", "system.notice", "{}"],
      })),
      (error: unknown) => error instanceof Error && /row-level security policy/i.test(error.message),
    );

    // max=1 forces the next query to reuse the transaction's physical connection.
    // A transaction-local setting must have disappeared after COMMIT.
    const cleared = await appPool.query<{ tenant: string | null }>(
      "SELECT current_setting('social.app_id', true) AS tenant",
    );
    equal(cleared.rows[0]?.tenant, "");

    const drifted = [{
      ...migration,
      sql: migration.sql + "\n-- mutated after application",
    }];
    await rejects(manager.migrate(drifted), /Migration drift detected/);
  } finally {
    await database.close();
    await appPool.end();
    await adminPool.end();
  }
});
