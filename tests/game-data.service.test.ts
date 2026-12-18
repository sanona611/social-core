import assert from "node:assert/strict";
import test from "node:test";
import { GameDataService } from "../src/game-data/game-data.service.js";
import type { PlayerGameData, PlayerGameDataDocument, PlayerGameDataRepository } from "../src/game-data/game-data.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

class MemoryGameData implements PlayerGameDataRepository {
  readonly rows = new Map<string, PlayerGameData>();
  async findPlayerData(input: { appId: AppId; appUserId: AppUserId }) {
    return this.rows.get(`${input.appId}:${input.appUserId}`) ?? null;
  }
  async mergePlayerData(input: { appId: AppId; appUserId: AppUserId; patch: PlayerGameDataDocument; now: Date }) {
    const key = `${input.appId}:${input.appUserId}`;
    const old = this.rows.get(key);
    const value: PlayerGameData = {
      appId: input.appId, appUserId: input.appUserId,
      data: { ...(old?.data ?? {}), ...input.patch },
      version: (old?.version ?? 0) + 1,
      createdAt: old?.createdAt ?? input.now, updatedAt: input.now,
    };
    this.rows.set(key, value);
    return value;
  }
}
const allowed: AppCapabilityChecker = {
  async assertEnabled() {},
  async isEnabled() { return true; },
};
const denied: AppCapabilityChecker = {
  async assertEnabled() { throw new Error("disabled"); },
  async isEnabled() { return false; },
};
const app = "game-one" as AppId;
const user = "player-one" as AppUserId;

test("new player reads an empty document without creating a row", async () => {
  const repository = new MemoryGameData();
  const service = new GameDataService(repository, { capabilities: allowed });
  const result = await service.get({ appId: app, appUserId: user });
  assert.deepEqual(result.data, {});
  assert.equal(result.version, 0);
  assert.equal(repository.rows.size, 0);
});

test("partial updates preserve unrelated fields and increment the version", async () => {
  const repository = new MemoryGameData();
  const service = new GameDataService(repository, { capabilities: allowed });
  const first = await service.update({ appId: app, appUserId: user, patch: { bestLevel: 20, stage: 3 } });
  const second = await service.update({ appId: app, appUserId: user, patch: { bestLevel: 25 } });
  assert.deepEqual(second.data, { bestLevel: 25, stage: 3 });
  assert.equal(first.version, 1);
  assert.equal(second.version, 2);
});

test("player data is isolated by app and player identity", async () => {
  const repository = new MemoryGameData();
  const service = new GameDataService(repository, { capabilities: allowed });
  await service.update({ appId: app, appUserId: user, patch: { bestLevel: 20 } });
  const otherApp = await service.get({ appId: "game-two" as AppId, appUserId: user });
  const otherPlayer = await service.get({ appId: app, appUserId: "player-two" as AppUserId });
  assert.deepEqual(otherApp.data, {});
  assert.deepEqual(otherPlayer.data, {});
});

test("invalid values, prototype keys, and excessive payloads are rejected", async () => {
  const service = new GameDataService(new MemoryGameData(), { capabilities: allowed });
  await assert.rejects(() => service.update({ appId: app, appUserId: user, patch: { amount: Number.NaN } }), { code: "INVALID_GAME_DATA_INPUT" });
  await assert.rejects(() => service.update({ appId: app, appUserId: user, patch: JSON.parse('{"__proto__":{"polluted":true}}') }), { code: "INVALID_GAME_DATA_INPUT" });
  await assert.rejects(() => service.update({ appId: app, appUserId: user, patch: { value: "x".repeat(17000) } }), { code: "INVALID_GAME_DATA_INPUT" });
});

test("disabled Game Data capability denies reads and writes", async () => {
  const service = new GameDataService(new MemoryGameData(), { capabilities: denied });
  await assert.rejects(() => service.get({ appId: app, appUserId: user }), /disabled/);
  await assert.rejects(() => service.update({ appId: app, appUserId: user, patch: { bestLevel: 1 } }), /disabled/);
});
