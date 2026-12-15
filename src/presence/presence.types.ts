import type { AppId, AppUserId } from "../identity/identity.types.js";

export type PresenceVisibility = "everyone" | "friends" | "nobody";
export type PresenceStatus = "online" | "offline";

export interface PresencePrivacy {
  readonly visibility: PresenceVisibility;
  readonly showLastSeen: boolean;
}

export interface UserPresence {
  readonly appId: AppId;
  readonly userId: AppUserId;
  readonly status: PresenceStatus;
  readonly lastSeenAt: Date | null;
}

export interface PresencePort {
  heartbeat(input: {
    appId: AppId; userId: AppUserId; sessionId: string; now: Date; expiresAt: Date;
  }): Promise<void>;
  disconnect(input: { appId: AppId; userId: AppUserId; sessionId: string }): Promise<boolean>;
  setPrivacy(input: {
    appId: AppId; userId: AppUserId; privacy: PresencePrivacy; now: Date;
  }): Promise<PresencePrivacy>;
  getPresence(input: {
    appId: AppId; viewerId: AppUserId; targetId: AppUserId; now: Date;
  }): Promise<UserPresence | null>;
  listFriendsPresence(input: {
    appId: AppId; viewerId: AppUserId; limit: number; now: Date;
  }): Promise<readonly UserPresence[]>;
}

export class InvalidPresenceInputError extends Error {
  readonly code = "INVALID_PRESENCE_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidPresenceInputError"; }
}
