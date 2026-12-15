import type {
  AppAccount,
  AppId,
  AppUserId,
  GlobalIdentity,
  GlobalUserId,
} from "../identity/identity.types.js";

/** A proof token is short-lived, single-use, and bound to one exact app account. */
export interface AccountOwnershipProof {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly token: string;
}

export interface LinkAccountsInput {
  readonly first: AccountOwnershipProof;
  readonly second: AccountOwnershipProof;
  /** Explicit confirmation by the user after both accounts are displayed for review. */
  readonly confirmed: true;
}

export interface IdentityLinkAuditEvent {
  readonly type: "identity.accounts_linked";
  readonly globalUserId: GlobalUserId;
  readonly accounts: readonly [
    { readonly appId: AppId; readonly appUserId: AppUserId },
    { readonly appId: AppId; readonly appUserId: AppUserId },
  ];
  readonly occurredAt: Date;
}

export interface IdentityLinkingPort {
  /**
   * Must atomically verify both accounts are eligible, create the global identity,
   * link both accounts, and persist the audit event in one database transaction.
   * Must reject accounts already linked to different global identities.
   */
  linkAccountsAtomically(input: {
    readonly globalIdentity: GlobalIdentity;
    readonly first: { readonly appId: AppId; readonly appUserId: AppUserId };
    readonly second: { readonly appId: AppId; readonly appUserId: AppUserId };
    readonly auditEvent: IdentityLinkAuditEvent;
  }): Promise<void>;
}

export interface AccountProofVerifier {
  /** Validates and consumes a single-use proof bound to the exact app/account pair. */
  /** Validates and consumes both single-use proofs atomically, or consumes neither. */
  verifyAndConsumePair(
    first: AccountOwnershipProof,
    second: AccountOwnershipProof,
  ): Promise<boolean>;
}

export interface GlobalUserIdGenerator {
  generate(): GlobalUserId;
}

export class InvalidAccountLinkRequestError extends Error {
  readonly code = "INVALID_ACCOUNT_LINK_REQUEST";
  constructor(message: string) {
    super(message);
    this.name = "InvalidAccountLinkRequestError";
  }
}

export class AccountOwnershipProofError extends Error {
  readonly code = "ACCOUNT_OWNERSHIP_PROOF_INVALID";
  constructor() {
    super("A valid ownership proof is required for each account.");
    this.name = "AccountOwnershipProofError";
  }
}

export class AccountLinkConflictError extends Error {
  readonly code = "ACCOUNT_LINK_CONFLICT";
  constructor(message: string) {
    super(message);
    this.name = "AccountLinkConflictError";
  }
}
