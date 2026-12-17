import { createHash } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { AppStatusChecker } from "../app-registry/app-registry.types.js";

export interface ActiveAccessSession {
  readonly sessionId: string;
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly accessExpiresAt: Date;
}
export interface AccessTokenAuthenticationPort {
  findActiveSessionByAccessTokenHash(input: { readonly appId: AppId; readonly accessTokenHash: string }): Promise<ActiveAccessSession | null>;
}
export interface AuthenticatedSession extends ActiveAccessSession {}
export interface AccessTokenAuthenticatorOptions { readonly now?: () => Date; }

export class AccessTokenAuthenticator {
  private readonly now: () => Date;
  constructor(
    private readonly persistence: AccessTokenAuthenticationPort,
    options: AccessTokenAuthenticatorOptions = {},
    private readonly capabilities: AppCapabilityChecker,
    private readonly appStatus: AppStatusChecker,
  ) {
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new TypeError("The access token authenticator clock must be a function.");
    }
    this.now = options.now ?? (() => new Date());
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("The access token authenticator clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async authenticate(input: { readonly appId: AppId; readonly accessToken: string }): Promise<AuthenticatedSession | null> {
    if (!input || typeof input.appId !== "string" || !input.appId.trim() ||
        typeof input.accessToken !== "string" || input.accessToken.length < 32 || input.accessToken.length > 512) return null;

    await this.appStatus.assertActive(input.appId);
    await this.capabilities.assertEnabled(input.appId, "identity");

    const now = this.currentTime();
    const accessTokenHash = createHash("sha256").update(input.accessToken, "utf8").digest("hex");
    const session = await this.persistence.findActiveSessionByAccessTokenHash({ appId: input.appId, accessTokenHash });
    if (!session || session.appId !== input.appId ||
        typeof session.sessionId !== "string" || !session.sessionId ||
        typeof session.appUserId !== "string" || !session.appUserId ||
        !(session.accessExpiresAt instanceof Date) || !Number.isFinite(session.accessExpiresAt.getTime()) ||
        session.accessExpiresAt.getTime() <= now.getTime()) return null;
    return session;
  }
}
