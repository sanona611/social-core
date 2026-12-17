import assert from "node:assert/strict";
import testCase from "node:test";
import { AppCapabilitiesService } from "../src/app-capabilities/index.js";
import type { AppCapabilities, AppCapabilitiesPort } from "../src/app-capabilities/index.js";
import type { AppId } from "../src/identity/identity.types.js";

class MemoryCapabilities implements AppCapabilitiesPort {
  value: AppCapabilities | null = null;
  private tail: Promise<void> = Promise.resolve();
  async getCapabilities(): Promise<AppCapabilities | null> { return this.value; }
  async updateCapabilities(
    _appId: AppId,
    update: (current: AppCapabilities | null) => AppCapabilities,
  ): Promise<AppCapabilities> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      this.value = update(this.value);
      return this.value;
    } finally {
      release();
    }
  }
}
const appId = "game-one" as AppId;

testCase("capabilities default to enabled modules with privacy-sensitive last-seen disabled", async () => {
  const service = new AppCapabilitiesService(new MemoryCapabilities());
  const value = await service.get(appId);
  assert.equal(value.presence, true);
  assert.equal(value["presence.lastSeen"], false);
});

testCase("apps can disable an unused module and runtime checks deny it", async () => {
  const service = new AppCapabilitiesService(new MemoryCapabilities());
  await service.update(appId, { presence: false, "presence.lastSeen": false });
  assert.equal(await service.isEnabled(appId, "presence"), false);
  await assert.rejects(() => service.assertEnabled(appId, "presence"), { code: "APP_CAPABILITY_DISABLED" });
});

testCase("dependent capabilities cannot remain enabled when a module is disabled", async () => {
  const service = new AppCapabilitiesService(new MemoryCapabilities());
  const withoutPresence = await service.update(appId, { presence: false });
  assert.equal(withoutPresence.presence, false);
  assert.equal(withoutPresence["presence.lastSeen"], false);
  await assert.rejects(() => service.update(appId, { messaging: false }), { code: "INVALID_APP_CAPABILITIES" });
  const withoutMessaging = await service.update(appId, {
    messaging: false,
    "notifications.readReceipts": false,
  });
  assert.equal(withoutMessaging.messaging, false);
  assert.equal(withoutMessaging["notifications.readReceipts"], false);
});

testCase("last-seen can be enabled independently while presence remains enabled", async () => {
  const service = new AppCapabilitiesService(new MemoryCapabilities());
  const value = await service.update(appId, { "presence.lastSeen": true });
  assert.equal(value["presence.lastSeen"], true);
});

testCase("capability reads and update results do not expose persistence-owned objects", async () => {
  const port = new MemoryCapabilities();
  const service = new AppCapabilitiesService(port);
  const initial = await service.get(appId) as Record<string, boolean>;
  initial.messaging = false;
  assert.equal((await service.get(appId)).messaging, true);

  const updated = await service.update(appId, { presence: false }) as Record<string, boolean>;
  updated.presence = true;
  assert.equal((await service.get(appId)).presence, false);
  assert.equal(port.value?.presence, false);
});

testCase("capability service validates its injected clock before persistence", async () => {
  const port = new MemoryCapabilities();
  assert.throws(() => new AppCapabilitiesService(port, null as never), /clock must be a function/);
  const service = new AppCapabilitiesService(port, () => new Date(Number.NaN));
  await assert.rejects(() => service.update(appId, { presence: false }), /clock must return a valid Date/);
  assert.equal(port.value, null);
});

testCase("capability service passes an isolated timestamp to persistence", async () => {
  const source = new Date("2026-01-01T00:00:00.000Z");
  let persistedAt: Date | undefined;
  const port: AppCapabilitiesPort = {
    async getCapabilities() { return null; },
    async updateCapabilities(_id, update, updatedAt) {
      persistedAt = updatedAt;
      updatedAt.setUTCFullYear(2030);
      return update(null);
    },
  };
  const service = new AppCapabilitiesService(port, () => source);
  await service.update(appId, { presence: false });
  assert.equal(source.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(persistedAt?.toISOString(), "2030-01-01T00:00:00.000Z");
});

testCase("concurrent partial updates are serialized and never overwrite unrelated changes", async () => {
  const port = new MemoryCapabilities();
  const service = new AppCapabilitiesService(port);
  const [presence, moderation] = await Promise.all([
    service.update(appId, { presence: false, "presence.lastSeen": false }),
    service.update(appId, { moderation: false }),
  ]);
  assert.equal(presence.presence, false);
  assert.equal(moderation.moderation, false);
  const stored = await service.get(appId);
  assert.equal(stored.presence, false);
  assert.equal(stored.moderation, false);
});
