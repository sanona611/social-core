import { test } from "node:test";
import { equal, rejects, throws } from "node:assert/strict";
import {
  SocialCore,
  type DatabaseAdapter,
  type QueryResult,
  type SqlQuery,
  type TenantTransaction,
} from "@social-core/core-foundation";
import {
  createProfilesModule,
  ProfileValidationError,
} from "../src/index.js";

function createDatabase(): DatabaseAdapter {
  const rows = new Map<string, {
    app_id: string; user_id: string; display_name: string; bio: string;
    created_at: Date; updated_at: Date;
  }>();
  return {
    async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
      const tx: TenantTransaction = {
        appId,
        async query<Row>(query: SqlQuery): Promise<QueryResult<Row>> {
          const values = query.values ?? [];
          const userId = String(values[1] ?? "");
          const key = `${appId}:${userId}`;
          if (query.text.includes("INSERT INTO")) {
            const now = new Date();
            const previous = rows.get(key);
            const row = {
              app_id: appId, user_id: userId, display_name: String(values[2]),
              bio: String(values[3]), created_at: previous?.created_at ?? now, updated_at: now,
            };
            rows.set(key, row);
            return { rows: [row as Row], rowCount: 1 };
          }
          const row = rows.get(key);
          return { rows: (row ? [row as Row] : []), rowCount: row ? 1 : 0 };
        },
      };
      return work(tx);
    },
    async close() {},
  };
}

test("creates and reads an app-scoped profile", async () => {
  const database = createDatabase();
  const core = await SocialCore.create({
    app: { id: "profiles-app" },
    modules: [createProfilesModule({ database })],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const profiles = core.getModule<ReturnType<typeof createProfilesModule> extends never ? never : import("../src/profiles-module.js").ProfilesServices>("profiles");

  const saved = await profiles.updateMyProfile(actor, {
    displayName: "  Ada  ",
    bio: "  Builder  ",
  });
  equal(saved.appId, "profiles-app");
  equal(saved.displayName, "Ada");
  equal(saved.bio, "Builder");
  equal((await profiles.getMyProfile(actor))?.userId, "user-1");
  await core.close();
});

test("rejects fabricated actors before database access", async () => {
  const core = await SocialCore.create({
    app: { id: "actor-check" },
    modules: [createProfilesModule({ database: createDatabase() })],
  });
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  throws(
    () => profiles.getMyProfile({ appId: "actor-check", userId: "forged" }),
    /Actor context was not issued/,
  );
  await core.close();
});

test("validates profile fields", async () => {
  const core = await SocialCore.create({
    app: { id: "validation-app" },
    modules: [createProfilesModule({ database: createDatabase() })],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  await rejects(
    profiles.updateMyProfile(actor, { displayName: " " }),
    (error: unknown) => error instanceof ProfileValidationError && error.code === "INVALID_PROFILE_INPUT",
  );
  await core.close();
});
