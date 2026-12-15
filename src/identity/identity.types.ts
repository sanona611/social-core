/** Opaque identifiers. Provider subjects and Telegram IDs must never be used as these IDs. */
export type AppId = string & { readonly __brand: "AppId" };
export type AppUserId = string & { readonly __brand: "AppUserId" };
export type GlobalUserId = string & { readonly __brand: "GlobalUserId" };
export type IdentityId = string & { readonly __brand: "IdentityId" };

export type IdentityProvider =
  | "telegram"
  | "google"
  | "apple"
  | "email"
  | "passkey"
  | "phone"
  | (string & {});

export interface VerifiedExternalIdentity {
  readonly provider: IdentityProvider;
  readonly issuer: string;
  /** Stable subject issued by the provider; unique within that provider/issuer. */
  readonly subject: string;
  readonly verifiedAt: Date;
}

export interface AppAccount {
  readonly id: AppUserId;
  readonly appId: AppId;
  /** Optional: standalone app accounts are valid. */
  readonly globalUserId: GlobalUserId | null;
  readonly createdAt: Date;
}

export interface GlobalIdentity {
  readonly id: GlobalUserId;
  readonly createdAt: Date;
}

/**
 * Provider credentials are linked through explicit identity records.
 * Linking credentials or app accounts must be an authenticated, audited workflow;
 * matching email addresses or display names is never sufficient proof.
 */
export interface ExternalIdentityRecord {
  readonly id: IdentityId;
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly provider: IdentityProvider;
  readonly issuer: string;
  readonly subject: string;
  readonly verifiedAt: Date;
}
