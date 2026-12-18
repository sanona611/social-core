import type { GlobalIdentity } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import {
  AccountOwnershipProofError,
  InvalidAccountLinkRequestError,
  type AccountProofVerifier,
  type IdentityLinkingPort,
  type LinkAccountsInput,
  type IdentityLinkAuditEvent,
  type GlobalUserIdGenerator,
} from "./identity-linking.types.js";

export class IdentityLinkingService {
  constructor(
    private readonly proofs: AccountProofVerifier,
    private readonly repository: IdentityLinkingPort,
    private readonly ids: GlobalUserIdGenerator,
    private readonly now: () => Date = () => new Date(),
    private readonly capabilities: AppCapabilityChecker,
  ) {
    if (typeof this.now !== "function") throw new TypeError("Identity-linking clock must be a function.");
    if (!this.ids || typeof this.ids.generate !== "function") throw new TypeError("Global user ID generator must provide generate().");
    if (!this.proofs || typeof this.proofs.verifyAndConsumePair !== "function") throw new TypeError("Account proof verifier is required.");
    if (!this.repository || typeof this.repository.linkAccountsAtomically !== "function") throw new TypeError("Identity-linking repository is required.");
    if (!this.capabilities || typeof this.capabilities.assertEnabled !== "function") throw new TypeError("App capability checker must provide assertEnabled().");
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Identity-linking clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async linkAccounts(input: LinkAccountsInput): Promise<GlobalIdentity> {
    if (!input || typeof input !== "object") throw new InvalidAccountLinkRequestError("A link request is required.");
    const { first, second } = input;
    if (input.confirmed !== true) throw new InvalidAccountLinkRequestError("Explicit confirmation is required.");
    for (const proof of [first, second]) {
      if (!proof || typeof proof !== "object"
        || typeof proof.appId !== "string" || !proof.appId.trim() || proof.appId !== proof.appId.trim() || proof.appId.length > 128
        || typeof proof.appUserId !== "string" || !proof.appUserId.trim() || proof.appUserId !== proof.appUserId.trim() || proof.appUserId.length > 128
        || typeof proof.token !== "string" || !proof.token.trim() || proof.token.length > 4096) {
        throw new InvalidAccountLinkRequestError("Both account identifiers and ownership proof tokens are required.");
      }
    }
    if (first.appId === second.appId && first.appUserId === second.appUserId) {
      throw new InvalidAccountLinkRequestError("An account cannot be linked to itself.");
    }
    if (first.appId === second.appId) {
      throw new InvalidAccountLinkRequestError("Linked accounts must belong to different applications.");
    }

    await this.capabilities.assertEnabled(first.appId, "identity");
    await this.capabilities.assertEnabled(second.appId, "identity");

    // Validate all locally generated values before consuming either single-use proof.
    const createdAt = this.currentTime();
    const globalUserId = this.ids.generate();
    if (typeof globalUserId !== "string" || !globalUserId.trim() || globalUserId !== globalUserId.trim() || globalUserId.length > 128) {
      throw new InvalidAccountLinkRequestError("Global user ID generator returned an invalid identifier.");
    }
    const globalIdentity: GlobalIdentity = {
      id: globalUserId,
      createdAt: new Date(createdAt.getTime()),
    };

    const firstAccount = { appId: first.appId, appUserId: first.appUserId };
    const secondAccount = { appId: second.appId, appUserId: second.appUserId };
    const firstProof = { ...first };
    const secondProof = { ...second };
    const bothVerified = await this.proofs.verifyAndConsumePair(firstProof, secondProof);
    if (bothVerified !== true) throw new AccountOwnershipProofError();

    const auditEvent: IdentityLinkAuditEvent = {
      type: "identity.accounts_linked",
      globalUserId: globalIdentity.id,
      accounts: [
        { ...firstAccount },
        { ...secondAccount },
      ],
      occurredAt: new Date(createdAt.getTime()),
    };

    await this.repository.linkAccountsAtomically({
      globalIdentity: { id: globalIdentity.id, createdAt: new Date(createdAt.getTime()) },
      first: { ...firstAccount },
      second: { ...secondAccount },
      auditEvent: {
        ...auditEvent,
        accounts: [{ ...firstAccount }, { ...secondAccount }],
        occurredAt: new Date(createdAt.getTime()),
      },
    });

    return { id: globalUserId, createdAt: new Date(createdAt.getTime()) };
  }
}
