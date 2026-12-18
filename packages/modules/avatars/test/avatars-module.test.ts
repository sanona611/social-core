import { test } from "node:test";
import { equal, rejects, ok } from "node:assert/strict";
import sharp from "sharp";
import {
  SocialCore, type DatabaseAdapter, type QueryResult, type SqlQuery,
  type StorageAdapter, type TenantTransaction,
} from "@social-core/core-foundation";
import { createAvatarsModule, AvatarValidationError } from "../src/index.js";

function createHarness() {
  const profiles = new Map<string, { avatar_key: string | null }>();
  const objects = new Map<string, Uint8Array>();
  const database: DatabaseAdapter = {
    async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
      const tx: TenantTransaction = {
        appId,
        async query<Row>(query: SqlQuery): Promise<QueryResult<Row>> {
          const values = query.values ?? [];
          if (query.text.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
          const userId = String(values[1] ?? "");
          const profileKey = appId + ":" + userId;
          if (query.text.includes("WITH previous AS") && query.text.includes("upserted AS")) {
            const previous = profiles.get(profileKey)?.avatar_key ?? null;
            profiles.set(profileKey, { avatar_key: String(values[3]) });
            return { rows: [{ previous_avatar_key: previous } as Row], rowCount: 1 };
          }
          if (query.text.includes("WITH previous AS") && query.text.includes("cleared AS")) {
            const previous = profiles.get(profileKey)?.avatar_key ?? null;
            if (profiles.has(profileKey)) profiles.set(profileKey, { avatar_key: null });
            return { rows: profiles.has(profileKey) ? [{ avatar_key: previous } as Row] : [], rowCount: profiles.has(profileKey) ? 1 : 0 };
          }
          if (query.text.includes("SELECT avatar_key")) {
            const key = profiles.get(profileKey)?.avatar_key ?? null;
            return { rows: profiles.has(profileKey) ? [{ avatar_key: key } as Row] : [], rowCount: profiles.has(profileKey) ? 1 : 0 };
          }
          throw new Error("Unexpected test query.");
        },
      };
      return work(tx);
    },
    async close() {},
  };
  const storage: StorageAdapter = {
    async put(input) {
      objects.set(input.appId + ":" + input.key, new Uint8Array(input.body));
      return { key: input.key, contentType: input.contentType, size: input.body.byteLength };
    },
    async get(input) {
      const value = objects.get(input.appId + ":" + input.key);
      return value ? new Uint8Array(value) : null;
    },
    async delete(input) { objects.delete(input.appId + ":" + input.key); },
  };
  return { database, storage, objects };
}

test("rejects fabricated actors before storage or database access", async () => {
  const harness = createHarness();
  const core = await SocialCore.create({
    app: { id: "avatar-test" },
    modules: [createAvatarsModule(harness)],
  });
  const avatars = core.getModule<import("../src/index.js").AvatarsServices>("avatars");
  await rejects(
    avatars.uploadMyAvatar({ appId: "avatar-test", userId: "forged" }, new Uint8Array([1])),
    /Actor context was not issued/,
  );
  await core.close();
});

test("rejects malformed, empty, and oversized image bytes", async () => {
  const harness = createHarness();
  const core = await SocialCore.create({
    app: { id: "avatar-invalid" },
    modules: [createAvatarsModule(harness)],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const avatars = core.getModule<import("../src/index.js").AvatarsServices>("avatars");
  await rejects(avatars.uploadMyAvatar(actor, new Uint8Array([0, 1, 2, 3, 4])),
    (error: unknown) => error instanceof AvatarValidationError);
  await rejects(avatars.uploadMyAvatar(actor, new Uint8Array()),
    (error: unknown) => error instanceof AvatarValidationError);
  await rejects(avatars.uploadMyAvatar(actor, new Uint8Array(5 * 1024 * 1024 + 1)),
    (error: unknown) => error instanceof AvatarValidationError);
  await core.close();
});

test("normalizes uploads, replaces old assets, and keeps app-scoped references", async () => {
  const harness = createHarness();
  const core = await SocialCore.create({
    app: { id: "avatar-app" },
    modules: [createAvatarsModule(harness)],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const avatars = core.getModule<import("../src/index.js").AvatarsServices>("avatars");
  const png = new Uint8Array(await sharp({ create: {
    width: 32, height: 24, channels: 3, background: { r: 20, g: 40, b: 60 },
  } }).png().toBuffer());

  const first = await avatars.uploadMyAvatar(actor, png);
  equal(first.contentType, "image/webp");
  ok(first.size > 0);
  equal(first.width, 32);
  equal(first.height, 24);
  equal((await avatars.getMyAvatar(actor))?.byteLength, first.size);

  const second = await avatars.uploadMyAvatar(actor, png);
  ok(second.key !== first.key);
  equal(second.cleanupPending, false);
  equal(harness.objects.has("avatar-app:" + first.key), false);
  equal((await avatars.getMyAvatar(actor))?.byteLength, second.size);

  await avatars.deleteMyAvatar(actor);
  equal(await avatars.getMyAvatar(actor), null);
  equal(harness.objects.has("avatar-app:" + second.key), false);
  await core.close();
});
