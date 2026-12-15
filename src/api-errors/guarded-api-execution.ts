import type { RequestAuthenticationInput, SocialCoreRequestGuard } from "../runtime/request-guard.js";
import type { SocialCoreRequestContext } from "../runtime/request-context.js";
import type { ApiErrorMapper, MappedApiError } from "./api-error-mapper.js";

export type SocialCoreApiExecution<T> =
  | { readonly status: "success"; readonly context: SocialCoreRequestContext; readonly value: T }
  | { readonly status: "error"; readonly error: MappedApiError };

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
  guard: Pick<SocialCoreRequestGuard, "runAuthorized">,
  input: RequestAuthenticationInput & { readonly permission: string },
  operation: (context: SocialCoreRequestContext) => Promise<T> | T,
  errors: Pick<ApiErrorMapper, "map">,
): Promise<SocialCoreApiExecution<T>> {
  try {
    const result = await guard.runAuthorized(input, operation);
    if (result.status === "unauthenticated") return { status: "error", error: unauthenticated };
    if (result.status === "forbidden") return { status: "error", error: forbidden };
    return { status: "success", context: result.context, value: result.value };
  } catch (error) {
    return { status: "error", error: errors.map(error) };
  }
}
