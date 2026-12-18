export type SocialCoreErrorCode =
  | "INVALID_CONFIGURATION"
  | "DUPLICATE_MODULE"
  | "MISSING_MODULE_DEPENDENCY"
  | "MODULE_DEPENDENCY_CYCLE"
  | "MODULE_NOT_FOUND"
  | "INVALID_LIFECYCLE_STATE"
  | "MODULE_INITIALIZATION_FAILED"
  | "IDENTITY_PROVIDER_NOT_CONFIGURED"
  | "AUTHENTICATION_FAILED"
  | "INVALID_ACTOR_CONTEXT"
  | "CROSS_APP_ACCESS_DENIED";

export class SocialCoreError extends Error {
  constructor(
    public readonly code: SocialCoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SocialCoreError";
  }
}
