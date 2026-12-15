import type { GlobalIdentity } from "../identity/identity.types.js";
import {
  AccountLinkConflictError,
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
  ) {}

  async linkAccounts(input: LinkAccountsInput): Promise<GlobalIdentity> {
    const { first, second } = input;

    if (input.confirmed !== true) {
      throw new InvalidAccountLinkRequestError("Explicit confirmation is required.");
    }
    if (!first.token.trim() || !second.token.trim()) {
      throw new InvalidAccountLinkRequestError("Both ownership proof tokens are required.");
    }
    if (first.appId === second.appId && first.appUserId === second.appUserId) {
      throw new InvalidAccountLinkRequestError("An account cannot be linked to itself.");
    }
    if (first.appId === second.appId) {
      throw new InvalidAccountLinkRequestError("Linked accounts must belong to different applications.");
    }

    // Consume proofs sequentially. Tokens must never be logged or persisted.
    const firstVerified = await this.proofs.verifyAndConsume(first);
    if (!firstVerified) throw new AccountOwnershipProofError();

    const secondVerified = await this.proofs.verifyAndConsume(second);
    if (!secondVerified) throw new AccountOwnershipProofError();

    const createdAt = this.now();
    const globalIdentity: GlobalIdentity = {
      id: this.ids.generate(),
      createdAt,
    };

    const auditEvent: IdentityLinkAuditEvent = {
      type: "identity.accounts_linked",
      globalUserId: globalIdentity.id,
      accounts: [
        { appId: first.appId, appUserId: first.appUserId },
        { appId: second.appId, appUserId: second.appUserId },
      ],
      occurredAt: createdAt,
    };

    try {
      await this.repository.linkAccountsAtomically({
        globalIdentity,
        first: { appId: first.appId, appUserId: first.appUserId },
        second: { appId: second.appId, appUserId: second.appUserId },
        auditEvent,
      });
    } catch (error) {
      if (error instanceof AccountLinkConflictError) throw error;
      throw error;
    }

    return globalIdentity;
  }
}
