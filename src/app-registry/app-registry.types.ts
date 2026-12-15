import type { AppId } from "../identity/identity.types.js";

export type AppStatus = "active" | "suspended";

export interface AppRegistration {
  readonly appId: AppId;
  /** Stable, URL-safe identifier unique across SocialCore. */
  readonly slug: string;
  readonly displayName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly status: AppStatus;
}

export interface RegisterAppInput {
  readonly appId: AppId;
  readonly slug: string;
  readonly displayName: string;
}

export interface AppRegistryPort {
  findById(appId: AppId): Promise<AppRegistration | null>;
  findBySlug(slug: string): Promise<AppRegistration | null>;
  create(app: AppRegistration): Promise<void>;
  update(app: AppRegistration): Promise<void>;
  list(): Promise<readonly AppRegistration[]>;
}

/**
 * Storage adapters must enforce unique constraints for app_id and slug.
 * This protects registration against concurrent requests, not only pre-checks.
 */
export class AppRegistryConflictError extends Error {
  readonly code = "APP_REGISTRY_CONFLICT";

  constructor(message: string) {
    super(message);
    this.name = "AppRegistryConflictError";
  }
}

export class AppNotFoundError extends Error {
  readonly code = "APP_NOT_FOUND";

  constructor(appId: AppId) {
    super(`Application not found: ${appId}`);
    this.name = "AppNotFoundError";
  }
}

export class InvalidAppRegistrationError extends Error {
  readonly code = "INVALID_APP_REGISTRATION";

  constructor(message: string) {
    super(message);
    this.name = "InvalidAppRegistrationError";
  }
}
