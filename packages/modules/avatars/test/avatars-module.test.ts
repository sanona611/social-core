import { test } from "node:test";
import { rejects } from "node:assert/strict";
import { SocialCore, type DatabaseAdapter, type StorageAdapter, type TenantTransaction } from "@social-core/core-foundation";
import { createAvatarsModule, AvatarValidationError } from "../src/index.js";

const database: DatabaseAdapter = {
  async transaction<T>(_appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    throw new Error("Database must not be accessed for invalid actors or images.");
  },
  async close() {},
};
const storage: StorageAdapter = {
  async put() { throw new Error("Storage must not be accessed."); },
  async get() { return null; },
  async delete() {},
};

test("rejects fabricated actors before storage or database access", async () => {
  const core = await SocialCore.create({
    app: { id: "avatar-test" },
    modules: [createAvatarsModule({ database, storage })],
  });
  const avatars = core.getModule<import("../src/index.js").AvatarsServices>("avatars");
  await rejects(
    avatars.uploadMyAvatar({ appId: "avatar-test", userId: "forged" }, new Uint8Array([1])),
    /Actor context was not issued/,
  );
  await core.close();
});

test("rejects malformed image bytes regardless of any client MIME claim", async () => {
  const core = await SocialCore.create({
    app: { id: "avatar-invalid" },
    modules: [createAvatarsModule({ database, storage })],
  });
  const actor = core.issueActor({ userId: "user-1" });
  const avatars = core.getModule<import("../src/index.js").AvatarsServices>("avatars");
  await rejects(
    avatars.uploadMyAvatar(actor, new Uint8Array([0, 1, 2, 3, 4])),
    (error: unknown) => error instanceof AvatarValidationError,
  );
  await rejects(
    avatars.uploadMyAvatar(actor, new Uint8Array()),
    (error: unknown) => error instanceof AvatarValidationError,
  );
  await core.close();
});
