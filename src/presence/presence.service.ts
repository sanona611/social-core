import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { PresencePort, PresencePrivacy, UserPresence } from "./presence.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import { InvalidPresenceInputError } from "./presence.types.js";

export interface PresenceServiceOptions {
  readonly now?: () => Date;
  readonly leaseTtlSeconds?: number;
  readonly maxFriendsPageSize?: number;
  readonly capabilities: AppCapabilityChecker;
}

export interface PresenceHeartbeat {
  readonly sessionId: string;
  readonly expiresAt: Date;
}

export class PresenceService {
  private readonly now: () => Date;
  private readonly leaseTtlSeconds: number;
  private readonly maxFriendsPageSize: number;
  private readonly capabilities: AppCapabilityChecker;

  constructor(private readonly port: PresencePort, options: PresenceServiceOptions) {
    this.now = options.now ?? (() => new Date());
    if (typeof this.now !== "function") {
      throw new TypeError("PresenceService clock must be a function.");
    }
    this.leaseTtlSeconds = options.leaseTtlSeconds ?? 90;
    this.maxFriendsPageSize = options.maxFriendsPageSize ?? 100;
    if (!options.capabilities) throw new TypeError("PresenceService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
    if (!Number.isInteger(this.leaseTtlSeconds) || this.leaseTtlSeconds < 15 || this.leaseTtlSeconds > 300) {
      throw new InvalidPresenceInputError("leaseTtlSeconds must be an integer between 15 and 300");
    }
    if (!Number.isInteger(this.maxFriendsPageSize) || this.maxFriendsPageSize < 1 || this.maxFriendsPageSize > 500) {
      throw new InvalidPresenceInputError("maxFriendsPageSize must be an integer between 1 and 500");
    }
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new InvalidPresenceInputError("PresenceService clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async heartbeat(input: { appId: AppId; userId: AppUserId; sessionId: string }): Promise<PresenceHeartbeat> {
    this.validateIdentity(input.appId, input.userId);
    await this.capabilities.assertEnabled(input.appId, "presence");
    const sessionId = input.sessionId;
    if (typeof sessionId !== "string" || sessionId.length < 8 || sessionId.length > 128) {
      throw new InvalidPresenceInputError("sessionId must contain between 8 and 128 characters");
    }
    const now = this.currentTime();
    const expiresAt = new Date(now.getTime() + this.leaseTtlSeconds * 1000);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now) {
      throw new InvalidPresenceInputError("Presence lease expiry is outside the valid date range.");
    }
    await this.port.heartbeat({ appId: input.appId, userId: input.userId, sessionId, now, expiresAt });
    return { sessionId, expiresAt };
  }

  async disconnect(input: { appId: AppId; userId: AppUserId; sessionId: string }): Promise<boolean> {
    this.validateIdentity(input.appId, input.userId);
    await this.capabilities.assertEnabled(input.appId, "presence");
    if (typeof input.sessionId !== "string" || input.sessionId.length < 8 || input.sessionId.length > 128) {
      throw new InvalidPresenceInputError("sessionId must contain between 8 and 128 characters");
    }
    return this.port.disconnect(input);
  }

  async setPrivacy(input: {
    appId: AppId; userId: AppUserId; visibility: PresencePrivacy["visibility"]; showLastSeen: boolean;
  }): Promise<PresencePrivacy> {
    this.validateIdentity(input.appId, input.userId);
    await this.capabilities.assertEnabled(input.appId, "presence");
    if (input.showLastSeen) await this.capabilities.assertEnabled(input.appId, "presence.lastSeen");
    if (!["everyone", "friends", "nobody"].includes(input.visibility) || typeof input.showLastSeen !== "boolean") {
      throw new InvalidPresenceInputError("Invalid presence privacy settings");
    }
    return this.port.setPrivacy({
      appId: input.appId,
      userId: input.userId,
      privacy: { visibility: input.visibility, showLastSeen: input.showLastSeen },
      now: this.currentTime(),
    });
  }

  async get(input: { appId: AppId; viewerId: AppUserId; targetId: AppUserId }): Promise<UserPresence | null> {
    this.validateIdentity(input.appId, input.viewerId);
    this.validateIdentity(input.appId, input.targetId);
    await this.capabilities.assertEnabled(input.appId, "presence");
    const result = await this.port.getPresence({ ...input, now: this.currentTime() });
    if (result && !(await this.capabilities.isEnabled(input.appId, "presence.lastSeen"))) {
      return { ...result, lastSeenAt: null };
    }
    return result;
  }

  async friends(input: { appId: AppId; viewerId: AppUserId; limit?: number }): Promise<readonly UserPresence[]> {
    this.validateIdentity(input.appId, input.viewerId);
    await this.capabilities.assertEnabled(input.appId, "presence");
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxFriendsPageSize) {
      throw new InvalidPresenceInputError(`limit must be an integer between 1 and ${this.maxFriendsPageSize}`);
    }
    return this.port.listFriendsPresence({ appId: input.appId, viewerId: input.viewerId, limit, now: this.currentTime() });
  }

  private validateIdentity(appId: AppId, userId: AppUserId): void {
    if (typeof appId !== "string" || appId.length < 1 || appId.length > 128 ||
        typeof userId !== "string" || userId.length < 1 || userId.length > 128) {
      throw new InvalidPresenceInputError("appId and userId are required");
    }
  }
}
