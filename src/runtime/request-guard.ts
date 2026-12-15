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

export type RequestGuardResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | { readonly status: "authorized"; readonly context: SocialCoreRequestContext };

export type AuthorizedRequestExecution<T> =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | { readonly status: "success"; readonly context: SocialCoreRequestContext; readonly value: T };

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

  /** Returns a distinct outcome so HTTP adapters can map 401 and 403 without guessing. */
  async authorizeRequest(
    input: RequestAuthenticationInput & { readonly permission: string },
  ): Promise<RequestGuardResult> {
    const context = await this.authenticate(input);
    if (!context) return { status: "unauthenticated" };
    if (!(await this.authorize(context, input.permission))) return { status: "forbidden" };
    return { status: "authorized", context };
  }

  /**
   * Runs an operation only after authentication and permission checks succeed.
   * Domain errors are deliberately propagated unchanged for host-specific mapping.
   */
  async runAuthorized<T>(
    input: RequestAuthenticationInput & { readonly permission: string },
    operation: (context: SocialCoreRequestContext) => Promise<T> | T,
  ): Promise<AuthorizedRequestExecution<T>> {
    const result = await this.authorizeRequest(input);
    if (result.status !== "authorized") return result;
    const value = await operation(result.context);
    return { status: "success", context: result.context, value };
  }

  /** Compatibility helper for callers that only need success or failure. */
  async authenticateAndAuthorize(
    input: RequestAuthenticationInput & { readonly permission: string },
  ): Promise<SocialCoreRequestContext | null> {
    const result = await this.authorizeRequest(input);
    return result.status === "authorized" ? result.context : null;
  }
}
