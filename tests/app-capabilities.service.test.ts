import assert from "node:assert/strict";
import testCase from "node:test";
import { AppCapabilitiesService } from "../src/app-capabilities/index.js";
import type { AppCapabilities, AppCapabilitiesPort } from "../src/app-capabilities/index.js";
import type { AppId } from "../src/identity/identity.types.js";

class MemoryCapabilities implements AppCapabilitiesPort {
  value: AppCapabilities | null = null;
  async getCapabilities(): Promise<AppCapabilities | null> { return this.value; }
  async saveCapabilities(_appId: AppId, value: AppCapabilities): Promise<void> { this.value = value; }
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
