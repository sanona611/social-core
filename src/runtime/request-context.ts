import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AuthenticatedSession } from "../authentication/access-token-authenticator.service.js";

export interface AuthenticatedPrincipal {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly sessionId: string;
}

export interface SocialCoreRequestContext {
  readonly principal: AuthenticatedPrincipal;
  readonly authenticatedAt: string;
  readonly accessExpiresAt: string;
}

export interface AccessTokenAuthenticationPort {
  authenticate(input: { readonly appId: AppId; readonly accessToken: string }): Promise<AuthenticatedSession | null>;
}

/**
 * Converts a verified bearer token into a server-trusted request principal.
 * appId must come from trusted host routing/configuration, never from request body/query.
 */
export class RequestContextFactory {
  constructor(
    private readonly authenticator: AccessTokenAuthenticationPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(input: { readonly appId: AppId; readonly accessToken: string }): Promise<SocialCoreRequestContext | null> {
    const session = await this.authenticator.authenticate(input);
    if (!session) return null;
    const principal = Object.freeze({
      appId: session.appId,
      appUserId: session.appUserId,
      sessionId: session.sessionId,
    });
    return Object.freeze({
      principal,
      authenticatedAt: this.now().toISOString(),
      accessExpiresAt: session.accessExpiresAt.toISOString(),
    });
  }
}
