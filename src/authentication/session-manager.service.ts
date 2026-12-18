import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AppId, AppUserId, IdentityId, VerifiedExternalIdentity } from "../identity/identity.types.js";
import type { SessionManagementPort, SessionManagerOptions, SessionTokenPair, SessionRecord, RefreshTokenRecord } from "./session.types.js";

export class InvalidSessionRequestError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidSessionRequestError"; }
}
export class InvalidRefreshTokenError extends Error {
  constructor() { super("Refresh token is invalid, expired, or revoked."); this.name = "InvalidRefreshTokenError"; }
}
export class RefreshTokenReuseError extends Error {
  constructor() { super("Refresh token reuse detected; the session family has been revoked."); this.name = "RefreshTokenReuseError"; }
}

const DEFAULT_ACCESS_TTL = 15 * 60;
const DEFAULT_REFRESH_TTL = 30 * 24 * 60 * 60;
const hashToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

export class SessionManagerService {
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;
  private readonly tokenGenerator: () => string;
  private readonly defaultUserRoleId: string | undefined;

  constructor(private readonly persistence: SessionManagementPort, options: SessionManagerOptions = {}) {
    this.accessTtl = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TTL;
    this.refreshTtl = options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TTL;
    if ((options.now !== undefined && typeof options.now !== "function") ||
        (options.generateId !== undefined && typeof options.generateId !== "function") ||
        (options.generateToken !== undefined && typeof options.generateToken !== "function")) {
      throw new InvalidSessionRequestError("Invalid session generator configuration.");
    }
    this.clock = options.now ?? (() => new Date());
    this.idGenerator = options.generateId ?? randomUUID;
    this.tokenGenerator = options.generateToken ?? (() => randomBytes(32).toString("base64url"));
    this.defaultUserRoleId = options.defaultUserRoleId;
    if (!Number.isSafeInteger(this.accessTtl) || this.accessTtl < 60 ||
        !Number.isSafeInteger(this.refreshTtl) || this.refreshTtl < this.accessTtl) {
      throw new InvalidSessionRequestError("Invalid session token lifetime configuration.");
    }
  }

  private currentTime(): Date {
    const value = this.clock();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new InvalidSessionRequestError("The session clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  private generateIdentifier(): string {
    const value = this.idGenerator();
    if (typeof value !== "string" || !value.trim() || value.length > 128) {
      throw new InvalidSessionRequestError("The session ID generator returned an invalid ID.");
    }
    return value;
  }

  private generateOpaqueToken(): string {
    const value = this.tokenGenerator();
    if (typeof value !== "string" || value.length < 32 || value.length > 512) {
      throw new InvalidSessionRequestError("The session token generator must return 32 to 512 characters.");
    }
    return value;
  }

  async createSession(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<SessionTokenPair> {
    if (!input.appId || !input.appUserId) throw new InvalidSessionRequestError("appId and appUserId are required.");
    const now = this.currentTime();
    const sessionId = this.generateIdentifier();
    const familyId = this.generateIdentifier();
    const accessToken = this.generateOpaqueToken();
    const refreshToken = this.generateOpaqueToken();
    const accessExpiresAt = new Date(now.getTime() + this.accessTtl * 1000);
    const refreshExpiresAt = new Date(now.getTime() + this.refreshTtl * 1000);
    const session: SessionRecord = {
      id: sessionId, appId: input.appId, appUserId: input.appUserId,
      accessTokenHash: hashToken(accessToken), createdAt: now, accessExpiresAt, revokedAt: null,
    };
    const refresh: RefreshTokenRecord = {
      id: this.generateIdentifier(), sessionId, familyId, tokenHash: hashToken(refreshToken),
      issuedAt: now, expiresAt: refreshExpiresAt, consumedAt: null,
      replacedByTokenId: null, revokedAt: null,
    };
    await this.persistence.createSessionAtomically({ session, refreshToken: refresh });
    return { sessionId, accessToken, refreshToken, accessExpiresAt, refreshExpiresAt };
  }


  async createSessionForIdentity(input: { readonly appId: AppId; readonly proposedAppUserId: AppUserId; readonly identityId: IdentityId; readonly identity: VerifiedExternalIdentity }): Promise<{ readonly appUserId: AppUserId; readonly accountCreated: boolean; readonly session: SessionTokenPair }> {
    if (!input.appId || !input.proposedAppUserId || !input.identityId) throw new InvalidSessionRequestError("appId, proposedAppUserId, and identityId are required.");
    const provision = this.persistence.provisionAccountAndSessionAtomically;
    if (!provision) throw new Error("ATOMIC_AUTHENTICATION_PROVISIONING_NOT_SUPPORTED");
    const now = this.currentTime(), sessionId = this.generateIdentifier(), familyId = this.generateIdentifier(), accessToken = this.generateOpaqueToken(), refreshToken = this.generateOpaqueToken();
    const accessExpiresAt = new Date(now.getTime() + this.accessTtl * 1000), refreshExpiresAt = new Date(now.getTime() + this.refreshTtl * 1000);
    const session: SessionRecord = { id: sessionId, appId: input.appId, appUserId: input.proposedAppUserId, accessTokenHash: hashToken(accessToken), createdAt: now, accessExpiresAt, revokedAt: null };
    const refresh: RefreshTokenRecord = { id: this.generateIdentifier(), sessionId, familyId, tokenHash: hashToken(refreshToken), issuedAt: now, expiresAt: refreshExpiresAt, consumedAt: null, replacedByTokenId: null, revokedAt: null };
    const resolved = await provision.call(this.persistence, {
      appId: input.appId, proposedAppUserId: input.proposedAppUserId,
      identityId: input.identityId, identity: input.identity,
      session: { session, refreshToken: refresh },
      ...(this.defaultUserRoleId ? { defaultUserRoleId: this.defaultUserRoleId } : {}),
    });
    return { appUserId: resolved.appUserId, accountCreated: resolved.created, session: { sessionId, accessToken, refreshToken, accessExpiresAt, refreshExpiresAt } };
  }

  async rotateRefreshToken(input: { readonly appId: AppId; readonly presentedToken: string }): Promise<SessionTokenPair> {
    if (!input.appId || typeof input.presentedToken !== "string" || input.presentedToken.length < 32 || input.presentedToken.length > 512) {
      throw new InvalidRefreshTokenError();
    }
    const now = this.currentTime();
    const accessToken = this.generateOpaqueToken();
    const refreshToken = this.generateOpaqueToken();
    const nextRefreshExpiresAt = new Date(now.getTime() + this.refreshTtl * 1000);
    const nextRefresh: Omit<RefreshTokenRecord, "sessionId" | "familyId"> = {
      id: this.generateIdentifier(), tokenHash: hashToken(refreshToken),
      issuedAt: now, expiresAt: nextRefreshExpiresAt, consumedAt: null,
      replacedByTokenId: null, revokedAt: null,
    };
    const result = await this.persistence.rotateRefreshTokenAtomically({
      appId: input.appId, presentedTokenHash: hashToken(input.presentedToken), now,
      nextAccessTokenHash: hashToken(accessToken),
      nextAccessExpiresAt: new Date(now.getTime() + this.accessTtl * 1000),
      nextRefreshToken: nextRefresh,
    });
    if (result.status === "reuse_detected") throw new RefreshTokenReuseError();
    if (result.status !== "rotated") throw new InvalidRefreshTokenError();
    return {
      sessionId: result.sessionId, accessToken, refreshToken,
      accessExpiresAt: new Date(now.getTime() + this.accessTtl * 1000),
      refreshExpiresAt: nextRefreshExpiresAt,
    };
  }

  async listSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly currentSessionId?: string }): Promise<readonly (import("./session.types.js").SessionListItem & { readonly current: boolean })[]> {
    if (!input.appId || !input.appUserId) throw new InvalidSessionRequestError("appId and appUserId are required.");
    const sessions = await this.persistence.listActiveSessions({ appId: input.appId, appUserId: input.appUserId, now: this.currentTime() });
    return sessions.map((session) => ({ ...session, current: session.sessionId === input.currentSessionId }));
  }

  /** Revoke every other active session belonging to this app-local account. */
  async revokeOtherSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly currentSessionId: string }): Promise<number> {
    if (!input.appId || !input.appUserId || !input.currentSessionId) {
      throw new InvalidSessionRequestError("appId, appUserId, and currentSessionId are required.");
    }
    return this.persistence.revokeOtherSessionsAtomically({
      appId: input.appId, appUserId: input.appUserId,
      exceptSessionId: input.currentSessionId, revokedAt: this.currentTime(),
    });
  }

  async revokeSession(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly sessionId: string }): Promise<void> {
    if (!input.appId || !input.appUserId || !input.sessionId) {
      throw new InvalidSessionRequestError("appId, appUserId, and sessionId are required.");
    }
    await this.persistence.revokeSessionAtomically({ ...input, revokedAt: this.currentTime() });
  }
}
