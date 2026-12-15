export {
  AccountLinkConflictError,
  AccountOwnershipProofError,
  InvalidAccountLinkRequestError,
} from "./identity-linking.types.js";

export type {
  AccountOwnershipProof,
  AccountProofVerifier,
  GlobalUserIdGenerator,
  IdentityLinkAuditEvent,
  IdentityLinkingPort,
  LinkAccountsInput,
} from "./identity-linking.types.js";

export { IdentityLinkingService } from "./identity-linking.service.js";
