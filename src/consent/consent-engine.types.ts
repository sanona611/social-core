import type { AppId, GlobalUserId } from "../identity/identity.types.js";
import type { ShareablePermission, SharingConsent } from "./consent.types.js";

export interface GrantConsentInput {
  readonly globalUserId: GlobalUserId;
  readonly sourceAppId: AppId;
  readonly targetAppId: AppId;
  readonly permission: ShareablePermission;
  readonly policyVersion: string;
}

export interface RevokeConsentInput {
  readonly consentId: string;
  readonly globalUserId: GlobalUserId;
  readonly sourceAppId: AppId;
  readonly targetAppId: AppId;
  readonly permission: ShareablePermission;
  readonly policyVersion: string;
}

export interface ConsentAuditEvent {
  readonly type: "consent.granted" | "consent.revoked";
  readonly consentId: string;
  readonly globalUserId: GlobalUserId;
  readonly sourceAppId: AppId;
  readonly targetAppId: AppId;
  readonly permission: ShareablePermission;
  readonly policyVersion: string;
  readonly occurredAt: Date;
}

export interface ConsentEnginePort {
  findActive(input: {
    readonly globalUserId: GlobalUserId;
    readonly sourceAppId: AppId;
    readonly targetAppId: AppId;
    readonly permission: ShareablePermission;
  }): Promise<SharingConsent | null>;

  /** Persist consent and audit event in one transaction; enforce unique active scope. */
  grantAtomically(input: {
    readonly consent: SharingConsent;
    readonly auditEvent: ConsentAuditEvent;
  }): Promise<SharingConsent>;

  /** Revoke only the exact consent scope and persist audit event in one transaction. */
  revokeAtomically(input: {
    readonly consentId: string;
    readonly globalUserId: GlobalUserId;
    readonly sourceAppId: AppId;
    readonly targetAppId: AppId;
    readonly permission: ShareablePermission;
    readonly revokedAt: Date;
    readonly auditEvent: ConsentAuditEvent;
  }): Promise<SharingConsent | null>;
}

export interface ConsentIdGenerator {
  generate(): string;
}

export class InvalidConsentRequestError extends Error {
  readonly code = "INVALID_CONSENT_REQUEST";
  constructor(message: string) {
    super(message);
    this.name = "InvalidConsentRequestError";
  }
}

export class ConsentNotFoundError extends Error {
  readonly code = "CONSENT_NOT_FOUND";
  constructor() {
    super("An active consent matching the supplied scope was not found.");
    this.name = "ConsentNotFoundError";
  }
}
