import assert from "node:assert/strict";
import testCase from "node:test";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import { PresenceService } from "../src/presence/index.js";
import type { PresencePort, PresencePrivacy, UserPresence } from "../src/presence/index.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";

class MemoryPresence implements PresencePort {
  readonly leases = new Map<string, Date>();
  readonly privacy = new Map<string, PresencePrivacy>();
  readonly records = new Map<string, UserPresence>();
  readonly observedTimes: Date[] = [];
  async heartbeat(input: { appId: AppId; userId: AppUserId; sessionId: string; now: Date; expiresAt: Date }): Promise<void> {
    this.observedTimes.push(input.now);
    this.leases.set(`${input.appId}:${input.userId}:${input.sessionId}`, input.expiresAt);
    this.records.set(`${input.appId}:${input.userId}`, {
      appId: input.appId, userId: input.userId, status: "online", lastSeenAt: null,
    });
  }
  async disconnect(input: { appId: AppId; userId: AppUserId; sessionId: string }): Promise<boolean> {
    return this.leases.delete(`${input.appId}:${input.userId}:${input.sessionId}`);
  }
  async setPrivacy(input: { appId: AppId; userId: AppUserId; privacy: PresencePrivacy; now: Date }): Promise<PresencePrivacy> {
    this.observedTimes.push(input.now);
    this.privacy.set(`${input.appId}:${input.userId}`, input.privacy);
    return input.privacy;
  }
  async getPresence(input: { appId: AppId; viewerId: AppUserId; targetId: AppUserId; now: Date }): Promise<UserPresence | null> {
    this.observedTimes.push(input.now);
    return this.records.get(`${input.appId}:${input.targetId}`) ?? null;
  }
  async listFriendsPresence(input: { now: Date }): Promise<readonly UserPresence[]> { this.observedTimes.push(input.now); return [...this.records.values()]; }
}

const appId = "presence-test" as AppId;
const userId = "user-1" as AppUserId;
const fixedNow = new Date("2026-12-15T12:00:00.000Z");

testCase("presence heartbeat creates an expiring app-local session lease", async () => {
  const port = new MemoryPresence();
  const service = new PresenceService(port, { now: () => fixedNow, leaseTtlSeconds: 60, capabilities: allowAllCapabilities });
  const result = await service.heartbeat({ appId, userId, sessionId: "session-123456" });
  assert.equal(result.sessionId, "session-123456");
  assert.equal(result.expiresAt.toISOString(), "2026-12-15T12:01:00.000Z");
  assert.equal(port.leases.size, 1);
});

testCase("presence disconnect removes only the authenticated session lease", async () => {
  const port = new MemoryPresence();
  const service = new PresenceService(port, { now: () => fixedNow, capabilities: allowAllCapabilities });
  await service.heartbeat({ appId, userId, sessionId: "session-123456" });
  await service.heartbeat({ appId, userId, sessionId: "session-abcdef" });
  assert.equal(await service.disconnect({ appId, userId, sessionId: "session-123456" }), true);
  assert.equal(port.leases.size, 1);
  assert.equal(await service.disconnect({ appId, userId, sessionId: "session-123456" }), false);
});

testCase("presence privacy settings are validated and persisted", async () => {
  const port = new MemoryPresence();
  const service = new PresenceService(port, { now: () => fixedNow, capabilities: allowAllCapabilities });
  const privacy = await service.setPrivacy({ appId, userId, visibility: "nobody", showLastSeen: false });
  assert.deepEqual(privacy, { visibility: "nobody", showLastSeen: false });
  await assert.rejects(
    () => service.setPrivacy({ appId, userId, visibility: "invalid" as never, showLastSeen: false }),
    { code: "INVALID_PRESENCE_INPUT" },
  );
});

testCase("presence rejects unsafe lease and pagination configuration", async () => {
  const port = new MemoryPresence();
  assert.throws(() => new PresenceService(port, { leaseTtlSeconds: 5, capabilities: allowAllCapabilities }), { code: "INVALID_PRESENCE_INPUT" });
  const service = new PresenceService(port, { maxFriendsPageSize: 10, capabilities: allowAllCapabilities });
  await assert.rejects(() => service.friends({ appId, viewerId: userId, limit: 11 }), { code: "INVALID_PRESENCE_INPUT" });
});


testCase("presence hides last-seen data when the capability is disabled", async () => {
  const port = new MemoryPresence();
  port.records.set(`${appId}:target-user`, {
    appId, userId: "target-user" as AppUserId, status: "offline",
    lastSeenAt: new Date("2026-12-15T11:00:00.000Z"),
  });
  const capabilities = {
    async assertEnabled(_appId: AppId, capability: string) {
      if (capability === "presence.lastSeen") throw new Error("CAPABILITY_DISABLED");
    },
    async isEnabled(_appId: AppId, capability: string) {
      return capability !== "presence.lastSeen";
    },
  };
  const service = new PresenceService(port, { now: () => fixedNow, capabilities });
  const presence = await service.get({
    appId, viewerId: userId, targetId: "target-user" as AppUserId,
  });
  assert.equal(presence?.status, "offline");
  assert.equal(presence?.lastSeenAt, null);
  await assert.rejects(
    service.setPrivacy({ appId, userId, visibility: "friends", showLastSeen: true }),
    /CAPABILITY_DISABLED/,
  );
});


testCase("presence validates its clock before persistence and clones returned timestamps", async () => {
  const port = new MemoryPresence();
  const invalid = new PresenceService(port, { now: () => new Date(Number.NaN), capabilities: allowAllCapabilities });
  await assert.rejects(
    invalid.heartbeat({ appId, userId, sessionId: "session-123456" }),
    { code: "INVALID_PRESENCE_INPUT" },
  );
  assert.equal(port.leases.size, 0);

  const source = new Date(fixedNow);
  const service = new PresenceService(port, { now: () => source, capabilities: allowAllCapabilities });
  const result = await service.heartbeat({ appId, userId, sessionId: "session-abcdef" });
  source.setTime(0);
  assert.equal(result.expiresAt.toISOString(), "2026-12-15T12:01:30.000Z");
  assert.equal(port.leases.get(`${appId}:${userId}:session-abcdef`)?.toISOString(), "2026-12-15T12:01:30.000Z");
});

testCase("presence rejects a non-function clock at construction", () => {
  assert.throws(() => new PresenceService(new MemoryPresence(), {
    now: 123 as unknown as () => Date,
    capabilities: allowAllCapabilities,
  }), /clock must be a function/);
});


testCase("all time-dependent presence operations reject invalid clock values before persistence", async () => {
  const port = new MemoryPresence();
  const service = new PresenceService(port, { now: () => new Date(Number.NaN), capabilities: allowAllCapabilities });
  await assert.rejects(service.setPrivacy({ appId, userId, visibility: "friends", showLastSeen: false }), { code: "INVALID_PRESENCE_INPUT" });
  await assert.rejects(service.get({ appId, viewerId: userId, targetId: "target" as AppUserId }), { code: "INVALID_PRESENCE_INPUT" });
  await assert.rejects(service.friends({ appId, viewerId: userId }), { code: "INVALID_PRESENCE_INPUT" });
  assert.equal(port.observedTimes.length, 0);
});

testCase("presence persistence receives owned clock snapshots", async () => {
  const port = new MemoryPresence();
  const source = new Date(fixedNow);
  const service = new PresenceService(port, { now: () => source, capabilities: allowAllCapabilities });
  await service.setPrivacy({ appId, userId, visibility: "friends", showLastSeen: false });
  await service.get({ appId, viewerId: userId, targetId: userId });
  await service.friends({ appId, viewerId: userId });
  assert.equal(port.observedTimes.length, 3);
  assert.ok(port.observedTimes.every((value) => value instanceof Date && value !== source));
  source.setTime(0);
  assert.ok(port.observedTimes.every((value) => value.getTime() === fixedNow.getTime()));
});
