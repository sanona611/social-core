import type { RequestAuthenticationInput, SocialCoreRequestGuard } from "../runtime/request-guard.js";
import type { SocialCoreRequestContext } from "../runtime/request-context.js";
import type { ApiErrorMapper, MappedApiError } from "./api-error-mapper.js";
import type { RateLimitService } from "../rate-limit/rate-limit.service.js";
import type { TokenBucketPolicy } from "../rate-limit/rate-limit.types.js";

export type SocialCoreApiExecution<T> =
  | { readonly status: "success"; readonly context: SocialCoreRequestContext; readonly value: T }
  | { readonly status: "error"; readonly error: MappedApiError }
  | { readonly status: "rate_limited"; readonly context: SocialCoreRequestContext; readonly retryAfterSeconds: number; readonly limit: number; readonly remaining: number; readonly resetAt: Date };

const unauthenticated: MappedApiError = Object.freeze({
  status: 401,
  body: Object.freeze({ error: Object.freeze({
    code: "AUTHENTICATION_REQUIRED",
    category: "unauthenticated",
    message: "Authentication is required or the credential is invalid.",
  }) }),
});

const forbidden: MappedApiError = Object.freeze({
  status: 403,
  body: Object.freeze({ error: Object.freeze({
    code: "OPERATION_FORBIDDEN",
    category: "forbidden",
    message: "The operation is not permitted.",
  }) }),
});

/**
 * Executes a protected operation and returns one safe, framework-neutral result.
 * Authentication/permission failures are standardized; thrown domain errors are
 * mapped through the explicit allow-list. Unknown errors are redacted by the mapper.
 */
export async function executeSocialCoreApiRequest<T>(
  guard: Pick<SocialCoreRequestGuard, "runAuthorized" | "authorizeRequest">,
  input: RequestAuthenticationInput & { readonly permission: string },
  operation: (context: SocialCoreRequestContext) => Promise<T> | T,
  errors: Pick<ApiErrorMapper, "map">,
  rateLimit?: { readonly service: RateLimitService; readonly policy: TokenBucketPolicy; readonly cost?: number },
): Promise<SocialCoreApiExecution<T>> {
  try {
    if (!rateLimit) {
      const result = await guard.runAuthorized(input, operation);
      if (result.status === "unauthenticated") return { status: "error", error: unauthenticated };
      if (result.status === "forbidden") return { status: "error", error: forbidden };
      return { status: "success", context: result.context, value: result.value };
    }
    const authorized = await guard.authorizeRequest(input);
    if (authorized.status === "unauthenticated") return { status: "error", error: unauthenticated };
    if (authorized.status === "forbidden") return { status: "error", error: forbidden };
    const decision = await rateLimit.service.consume({
      appId: authorized.context.principal.appId,
      subject: `user:${authorized.context.principal.appUserId}`,
      policy: rateLimit.policy,
      ...(rateLimit.cost === undefined ? {} : { cost: rateLimit.cost }),
    });
    if (!decision.allowed) return {
      status: "rate_limited", context: authorized.context,
      retryAfterSeconds: decision.retryAfterSeconds, limit: decision.limit,
      remaining: decision.remaining, resetAt: decision.resetAt,
    };
    const value = await operation(authorized.context);
    return { status: "success", context: authorized.context, value };
  } catch (error) {
    return { status: "error", error: errors.map(error) };
  }
}
