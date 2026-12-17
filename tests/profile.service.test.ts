import test from "node:test";
import assert from "node:assert/strict";
import { ProfileService, InvalidProfileInputError, ProfileUsernameConflictError } from "../src/profile/index.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { AppProfile, ProfileRepository } from "../src/profile/index.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";

const appId = "test-app" as AppId;
const userA = "user-a" as AppUserId;
const userB = "user-b" as AppUserId;

function fixture() {
  const profiles = new Map<string, AppProfile>();
  const key = (app: AppId, user: AppUserId) => app + ":" + user;
  const repo: ProfileRepository = {
    async findByAccount(input) { return profiles.get(key(input.appId, input.appUserId)) ?? null; },
    async findByUsername(input) {
      return [...profiles.values()].find(p => p.appId === input.appId && p.username === input.username) ?? null;
    },
    async saveAtomically(profile) { profiles.set(key(profile.appId, profile.appUserId), profile); return profile; },
  };
  return { service: new ProfileService(repo, { now: () => new Date("2026-01-01T00:00:00Z"), capabilities: allowAllCapabilities }), profiles };
}

test("profile save normalizes username and preserves original creation time", async () => {
  const { service } = fixture();
  const first = await service.save({ appId, appUserId: userA, username: "Alice_01", displayName: " Alice " });
  const second = await service.save({ appId, appUserId: userA, username: "ALICE_01", displayName: "Alice Updated" });
  assert.equal(first.username, "alice_01");
  assert.equal(second.createdAt.getTime(), first.createdAt.getTime());
  assert.equal(second.displayName, "Alice Updated");
});

test("username uniqueness is app-scoped", async () => {
  const { service } = fixture();
  await service.save({ appId, appUserId: userA, username: "same_name", displayName: "A" });
  await assert.rejects(() => service.save({ appId, appUserId: userB, username: "SAME_NAME", displayName: "B" }), ProfileUsernameConflictError);
  const otherApp = "other-app" as AppId;
  const created = await service.save({ appId: otherApp, appUserId: userB, username: "same_name", displayName: "B" });
  assert.equal(created.username, "same_name");
});

test("profile rejects unsafe avatar URLs, reserved usernames, and invalid display names", async () => {
  const { service } = fixture();
  await assert.rejects(() => service.save({ appId, appUserId: userA, username: "admin", displayName: "A" }), InvalidProfileInputError);
  await assert.rejects(() => service.save({ appId, appUserId: userA, avatarUrl: "http://example.com/a.png", displayName: "A" }), InvalidProfileInputError);
  await assert.rejects(() => service.save({ appId, appUserId: userA, displayName: "   " }), InvalidProfileInputError);
});

test("profile save rejects non-string runtime values for every text field", async () => {
  const { service } = fixture();
  await assert.rejects(() => service.save({ appId, appUserId: userA, username: 42 as any, displayName: "Alice" }), InvalidProfileInputError);
  await assert.rejects(() => service.save({ appId, appUserId: userA, bio: 42 as any, displayName: "Alice" }), InvalidProfileInputError);
  await assert.rejects(() => service.save({ appId, appUserId: userA, avatarUrl: {} as any, displayName: "Alice" }), InvalidProfileInputError);
  await assert.rejects(() => service.save({ appId, appUserId: userA, displayName: 42 as any }), InvalidProfileInputError);
});

test("profile lookup is scoped to the app-local account", async () => {
  const { service } = fixture();
  await service.save({ appId, appUserId: userA, displayName: "Alice" });
  assert.equal((await service.get({ appId, appUserId: userA }))?.displayName, "Alice");
  assert.equal(await service.get({ appId: "other-app" as AppId, appUserId: userA }), null);
});


test("profile lookup by username is normalized and app-scoped", async () => {
  const { service } = fixture();
  await service.save({ appId, appUserId: userA, username: "Alice_01", displayName: "Alice" });
  assert.equal((await service.getByUsername({ appId, username: " ALICE_01 " }))?.appUserId, userA);
  assert.equal(await service.getByUsername({ appId: "other-app" as AppId, username: "alice_01" }), null);
  await assert.rejects(() => service.getByUsername({ appId, username: "!" }), InvalidProfileInputError);
});
