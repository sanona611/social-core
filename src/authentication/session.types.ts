import type { AppId, AppUserId, IdentityId, IdentityProvider, VerifiedExternalIdentity } from "../identity/identity.types.js";

export interface AuthenticatedCredential {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly provider: IdentityProvider;
  readonly issuer: string;
  readonly subject: string;
}

export interface SessionRecord {
  readonly id: string;
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly accessTokenHash: string;
  readonly createdAt: Date;
  readonly accessExpiresAt: Date;
  readonly revokedAt: Date | null;
}

export interface RefreshTokenRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly familyId: string;
  readonly tokenHash: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  readonly replacedByTokenId: string | null;
  readonly revokedAt: Date | null;
}

export interface CreateSessionInput {
  readonly session: SessionRecord;
  readonly refreshToken: RefreshTokenRecord;
}

export interface RotateRefreshTokenInput {
  /** Optional only for direct legacy persistence callers; runtime service always supplies it. */
  readonly appId?: AppId;
  readonly presentedTokenHash: string;
  readonly now: Date;
  readonly nextAccessTokenHash: string;
  readonly nextAccessExpiresAt: Date;
  readonly nextRefreshToken: Omit<RefreshTokenRecord, "sessionId" | "familyId">;
}

export type RefreshRotationResult =
  | { readonly status: "rotated"; readonly sessionId: string }
  | { readonly status: "reuse_detected" | "not_found" | "expired" | "revoked" };

export interface SessionListItem {
  readonly sessionId: string;
  readonly createdAt: Date;
  readonly accessExpiresAt: Date;
  readonly refreshExpiresAt: Date;
}

export interface ProvisionAccountAndSessionInput {
  readonly appId: AppId;
  readonly proposedAppUserId: AppUserId;
  readonly identityId: IdentityId;
  readonly identity: VerifiedExternalIdentity;
  readonly session: CreateSessionInput;
  /** Optional preconfigured app role assigned in the same transaction as account and session creation. */
  readonly defaultUserRoleId?: string;
}

export interface SessionManagementPort {
  listActiveSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly now: Date }): Promise<readonly SessionListItem[]>;
  revokeOtherSessionsAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly exceptSessionId: string; readonly revokedAt: Date }): Promise<number>;
  createSessionAtomically(input: CreateSessionInput): Promise<void>;
  provisionAccountAndSessionAtomically?(input: ProvisionAccountAndSessionInput): Promise<{ readonly appUserId: AppUserId; readonly created: boolean }>;
  /** Must consume the presented token and insert its replacement in one transaction.
   * If a consumed token is presented again, revoke the entire token family atomically.
   */
  rotateRefreshTokenAtomically(input: RotateRefreshTokenInput): Promise<RefreshRotationResult>;
  revokeSessionAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly sessionId: string; readonly revokedAt: Date }): Promise<void>;
}

export interface SessionTokenPair {
  readonly sessionId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: Date;
  readonly refreshExpiresAt: Date;
}

export interface SessionManagerOptions {
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlSeconds?: number;
  readonly now?: () => Date;
  readonly generateId?: () => string;
  readonly generateToken?: () => string;
  readonly defaultUserRoleId?: string;
}
