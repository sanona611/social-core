import type { AppId } from "../identity/identity.types.js";
import type { AuthorizationService } from "../authorization/authorization.service.js";
import type { SocialCoreRequestContext } from "./request-context.js";
import type { RequestContextFactory } from "./request-context.js";

export interface RequestAuthenticationInput {
  /** Must be selected by trusted host routing/configuration. */
  readonly appId: AppId;
  /** Raw Authorization header value from the host HTTP adapter. */
  readonly authorizationHeader: string | null | undefined;
}

export interface RequestAuthorizationPort {
  authorize(input: {
    readonly appId: AppId;
    readonly appUserId: string;
    readonly permission: string;
  }): Promise<boolean>;
}

export class SocialCoreRequestGuard {
  constructor(
    private readonly contexts: Pick<RequestContextFactory, "create">,
    private readonly authorization: RequestAuthorizationPort | Pick<AuthorizationService, "authorize">,
  ) {}

  /** Accepts exactly one Bearer credential; malformed or absent headers fail closed. */
  async authenticate(input: RequestAuthenticationInput): Promise<SocialCoreRequestContext | null> {
    if (typeof input.authorizationHeader !== "string") return null;
    const match = /^Bearer ([A-Za-z0-9._~+\/-]+=*)$/i.exec(input.authorizationHeader.trim());
    if (!match) return null;
    return this.contexts.create({ appId: input.appId, accessToken: match[1]! });
  }

  /** Permission checks always use IDs from the verified context, never caller-supplied actor IDs. */
  authorize(context: SocialCoreRequestContext, permission: string): Promise<boolean> {
    return this.authorization.authorize({
      appId: context.principal.appId,
      appUserId: context.principal.appUserId,
      permission,
    });
  }

  async authenticateAndAuthorize(
    input: RequestAuthenticationInput & { readonly permission: string },
  ): Promise<SocialCoreRequestContext | null> {
    const context = await this.authenticate(input);
    if (!context || !(await this.authorize(context, input.permission))) return null;
    return context;
  }
}
