import type { AppId } from "../identity/identity.types.js";

export const APP_CAPABILITY_KEYS = [
  "identity", "profiles", "friendships", "messaging", "notifications",
  "moderation", "presence", "presence.lastSeen", "notifications.readReceipts", "gameData",
] as const;
export type AppCapabilityKey = typeof APP_CAPABILITY_KEYS[number];
export type AppCapabilities = Readonly<Record<AppCapabilityKey, boolean>>;

export interface AppCapabilitiesPort {
  getCapabilities(appId: AppId): Promise<AppCapabilities | null>;
  updateCapabilities(
    appId: AppId,
    update: (current: AppCapabilities | null) => AppCapabilities,
    updatedAt: Date,
  ): Promise<AppCapabilities>;
}
export interface AppCapabilityChecker {
  assertEnabled(appId: AppId, capability: AppCapabilityKey): Promise<void>;
  isEnabled(appId: AppId, capability: AppCapabilityKey): Promise<boolean>;
}
export class AppCapabilityDisabledError extends Error {
  readonly code = "APP_CAPABILITY_DISABLED";
  constructor(readonly appId: AppId, readonly capability: AppCapabilityKey) {
    super(`Capability '${capability}' is disabled for application '${appId}'.`);
    this.name = "AppCapabilityDisabledError";
  }
}
export class InvalidAppCapabilitiesError extends Error {
  readonly code = "INVALID_APP_CAPABILITIES";
  constructor(message: string) { super(message); this.name = "InvalidAppCapabilitiesError"; }
}
