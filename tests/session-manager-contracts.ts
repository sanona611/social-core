import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { SessionManagementPort, SessionRecord, RefreshTokenRecord, RotateRefreshTokenInput } from "../src/authentication/session.types.js";

const appId = "contract-app" as AppId;
const appUserId = "contract-user" as AppUserId;
const session: SessionRecord = {
  id: "session", appId, appUserId, accessTokenHash: "a".repeat(64),
  createdAt: new Date(), accessExpiresAt: new Date(Date.now() + 60_000), revokedAt: null,
};
const refresh: RefreshTokenRecord = {
  id: "refresh", sessionId: session.id, familyId: "family", tokenHash: "b".repeat(64),
  issuedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000),
  consumedAt: null, replacedByTokenId: null, revokedAt: null,
};
const rotation: RotateRefreshTokenInput = {
  presentedTokenHash: "b".repeat(64), now: new Date(), nextAccessTokenHash: "c".repeat(64),
  nextAccessExpiresAt: new Date(Date.now() + 60_000),
  nextRefreshToken: { ...refresh, id: "refresh-next", tokenHash: "d".repeat(64) },
};
export const sessionManagementPortContract: SessionManagementPort = {
  async listActiveSessions() { return []; },
  async revokeOtherSessionsAtomically() { return 0; },
  async createSessionAtomically() {},
  async rotateRefreshTokenAtomically() { return { status: "rotated", sessionId: session.id }; },
  async revokeSessionAtomically() {},
};
void [session, refresh, rotation, sessionManagementPortContract];
