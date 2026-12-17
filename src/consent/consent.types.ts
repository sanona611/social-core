import type { AppId, GlobalUserId } from "../identity/identity.types.js";

/** Deliberately excludes messages, conversations, reports, and admin audit data. */
export const SHAREABLE_PERMISSIONS = [
  "profile.display_name",
  "profile.avatar",
  "profile.username",
  "profile.friends",
  "presence.online",
  "game.statistics",
] as const;

export type ShareablePermission = (typeof SHAREABLE_PERMISSIONS)[number];

export interface SharingConsent {
  readonly id: string;
  readonly globalUserId: GlobalUserId;
  readonly sourceAppId: AppId;
  readonly targetAppId: AppId;
  readonly permission: ShareablePermission;
  readonly grantedAt: Date;
  readonly revokedAt: Date | null;
  readonly policyVersion: string;
}

/** Consent is scoped to one user, one source app, one target app, and one permission. */
export interface ConsentDecision {
  readonly allowed: boolean;
  readonly consentId: string | null;
}
