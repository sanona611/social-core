import { test } from "node:test";
import { equal, rejects, ok } from "node:assert/strict";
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
            return { rows: [row as unknown as Row], rowCount: 1 };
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
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");

  const saved = await profiles.updateMyProfile(actor, {
    displayName: "  Ada  ",
    bio: "  Builder  ",
  });
  equal(saved.appId, "profiles-app");
  equal(saved.displayName, "Ada");
  equal(saved.bio, "Builder");
  ok(Object.isFrozen(saved));
  equal((await profiles.getMyProfile(actor))?.userId, "user-1");
  await core.close();
});

test("rejects fabricated actors before database access", async () => {
  const core = await SocialCore.create({
    app: { id: "actor-check" },
    modules: [createProfilesModule({ database: createDatabase() })],
  });
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  await rejects(
    profiles.getMyProfile({ appId: "actor-check", userId: "forged" }),
    /Actor context was not issued/,
  );
  await core.close();
});

test("rejects actors issued by a different SocialCore instance", async () => {
  const database = createDatabase();
  const appA = await SocialCore.create({ app: { id: "actor-a" }, modules: [createProfilesModule({ database })] });
  const appB = await SocialCore.create({ app: { id: "actor-b" }, modules: [createProfilesModule({ database })] });
  const actorA = appA.issueActor({ userId: "user-1" });
  const profilesB = appB.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  await rejects(profilesB.getMyProfile(actorA), /Actor context was not issued/);
  await appA.close();
  await appB.close();
});

test("validates display name and bio boundaries", async () => {
  const core = await SocialCore.create({
    app: { id: "validation-app" },
    modules: [createProfilesModule({ database: createDatabase() })],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  const invalidInputs = [
    { displayName: " " },
    { displayName: "x".repeat(81) },
    { displayName: "Valid", bio: "x".repeat(501) },
    { displayName: "Valid", bio: 42 as unknown as string },
  ];
  for (const input of invalidInputs) {
    await rejects(
      profiles.updateMyProfile(actor, input),
      (error: unknown) => error instanceof ProfileValidationError && error.code === "INVALID_PROFILE_INPUT",
    );
  }
  const boundary = await profiles.updateMyProfile(actor, {
    displayName: "x".repeat(80),
    bio: "y".repeat(500),
  });
  equal(boundary.displayName.length, 80);
  equal(boundary.bio.length, 500);
  await core.close();
});

test("isolates profiles between SocialCore app instances", async () => {
  const database = createDatabase();
  const appA = await SocialCore.create({
    app: { id: "app-a" },
    modules: [createProfilesModule({ database })],
  });
  const appB = await SocialCore.create({
    app: { id: "app-b" },
    modules: [createProfilesModule({ database })],
  });
  const actorA = appA.issueActor({ userId: "shared-user" });
  const actorB = appB.issueActor({ userId: "shared-user" });
  const profilesA = appA.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  const profilesB = appB.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");

  await profilesA.updateMyProfile(actorA, { displayName: "Alpha" });
  equal(await profilesB.getMyProfile(actorB), null);
  await profilesB.updateMyProfile(actorB, { displayName: "Beta" });
  equal((await profilesA.getMyProfile(actorA))?.displayName, "Alpha");
  equal((await profilesB.getMyProfile(actorB))?.displayName, "Beta");
  await appA.close();
  await appB.close();
});

test("concurrent updates preserve a valid complete profile", async () => {
  const core = await SocialCore.create({
    app: { id: "concurrency-app" },
    modules: [createProfilesModule({ database: createDatabase() })],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const profiles = core.getModule<import("../src/profiles-module.js").ProfilesServices>("profiles");
  const results = await Promise.all([
    profiles.updateMyProfile(actor, { displayName: "First", bio: "one" }),
    profiles.updateMyProfile(actor, { displayName: "Second", bio: "two" }),
  ]);
  equal(results.length, 2);
  for (const result of results) {
    ok(["First", "Second"].includes(result.displayName));
    ok(["one", "two"].includes(result.bio));
    equal(result.appId, "concurrency-app");
  }
  const final = await profiles.getMyProfile(actor);
  ok(final);
  ok(["First", "Second"].includes(final.displayName));
  ok(["one", "two"].includes(final.bio));
  await core.close();
});
