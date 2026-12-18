import type { AppId } from "../identity/identity.types.js";
import {
  APP_CAPABILITY_KEYS, AppCapabilityDisabledError, InvalidAppCapabilitiesError,
  type AppCapabilities, type AppCapabilitiesPort, type AppCapabilityChecker, type AppCapabilityKey,
} from "./app-capabilities.types.js";

const DEFAULTS: AppCapabilities = Object.freeze({
  identity: true, profiles: true, friendships: true, messaging: true,
  notifications: true, moderation: true, presence: true,
  "presence.lastSeen": false, "notifications.readReceipts": true, gameData: false,
});
const DEPENDENCIES: Partial<Record<AppCapabilityKey, readonly AppCapabilityKey[]>> = {
  "presence.lastSeen": ["presence"],
  "notifications.readReceipts": ["notifications", "messaging"],
  messaging: ["friendships"],
  notifications: ["identity"],
  moderation: ["identity"],
  profiles: ["identity"],
  friendships: ["identity"],
  presence: ["identity"],
  gameData: ["identity"],
};

export class AppCapabilitiesService implements AppCapabilityChecker {
  constructor(
    private readonly port: AppCapabilitiesPort,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (typeof this.now !== "function") throw new TypeError("App capabilities clock must be a function.");
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("App capabilities clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async get(appId: AppId): Promise<AppCapabilities> {
    this.validateAppId(appId);
    const stored = await this.port.getCapabilities(appId);
    return { ...DEFAULTS, ...(stored ?? {}) };
  }

  async update(appId: AppId, changes: Partial<Record<AppCapabilityKey, boolean>>): Promise<AppCapabilities> {
    this.validateAppId(appId);
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new InvalidAppCapabilitiesError("Capability changes must be an object.");
    }
    for (const [key, value] of Object.entries(changes)) {
      if (!(APP_CAPABILITY_KEYS as readonly string[]).includes(key) || typeof value !== "boolean") {
        throw new InvalidAppCapabilitiesError(`Unknown capability or non-boolean value: ${key}`);
      }
    }

    const updatedAt = this.currentTime();
    const persisted = await this.port.updateCapabilities(appId, (stored) => {
      const next = { ...DEFAULTS, ...(stored ?? {}), ...changes } as Record<AppCapabilityKey, boolean>;
      for (const key of APP_CAPABILITY_KEYS) {
        if (!next[key]) {
          for (const dependent of APP_CAPABILITY_KEYS) {
            if (DEPENDENCIES[dependent]?.includes(key) && next[dependent]) {
              throw new InvalidAppCapabilitiesError(`Cannot disable '${key}' while dependent capability '${dependent}' is enabled.`);
            }
          }
        }
        if (next[key]) {
          for (const dependency of DEPENDENCIES[key] ?? []) {
            if (!next[dependency]) throw new InvalidAppCapabilitiesError(`'${key}' requires '${dependency}'.`);
          }
        }
      }
      return Object.freeze({ ...next }) as AppCapabilities;
    }, updatedAt);
    return { ...persisted };
  }

  async isEnabled(appId: AppId, capability: AppCapabilityKey): Promise<boolean> {
    return (await this.get(appId))[capability];
  }

  async assertEnabled(appId: AppId, capability: AppCapabilityKey): Promise<void> {
    if (!(await this.isEnabled(appId, capability))) throw new AppCapabilityDisabledError(appId, capability);
  }

  private validateAppId(appId: AppId): void {
    if (typeof appId !== "string" || appId.length < 1 || appId.length > 128) {
      throw new InvalidAppCapabilitiesError("appId is required.");
    }
  }
}
