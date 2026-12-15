import type { AppCapabilityChecker, AppCapabilityKey } from "../../src/app-capabilities/index.js";
import type { AppId } from "../../src/identity/identity.types.js";

export const allowAllCapabilities: AppCapabilityChecker = {
  async assertEnabled(_appId: AppId, _capability: AppCapabilityKey): Promise<void> {},
  async isEnabled(_appId: AppId, _capability: AppCapabilityKey): Promise<boolean> { return true; },
};
