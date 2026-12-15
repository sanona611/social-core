export type {
  AppAccount,
  AppId,
  AppUserId,
  ExternalIdentityRecord,
  GlobalIdentity,
  GlobalUserId,
  IdentityId,
  IdentityProvider,
  VerifiedExternalIdentity,
} from "./identity/identity.types.js";

export type {
  ConsentDecision,
  ShareablePermission,
  SharingConsent,
} from "./consent/consent.types.js";

export {
  AppNotFoundError,
  AppRegistryConflictError,
  InvalidAppRegistrationError,
  AppRegistryService,
} from "./app-registry/index.js";

export type {
  AppRegistration,
  AppRegistryPort,
  AppStatus,
  RegisterAppInput,
} from "./app-registry/index.js";

export {
  AccountLinkConflictError,
  AccountOwnershipProofError,
  InvalidAccountLinkRequestError,
  IdentityLinkingService,
} from "./identity-linking/index.js";

export type {
  AccountOwnershipProof,
  AccountProofVerifier,
  GlobalUserIdGenerator,
  IdentityLinkAuditEvent,
  IdentityLinkingPort,
  LinkAccountsInput,
} from "./identity-linking/index.js";

export {
  ConsentNotFoundError,
  InvalidConsentRequestError,
  ConsentEngineService,
} from "./consent/consent-engine.index.js";

export type {
  ConsentAuditEvent,
  ConsentEnginePort,
  ConsentIdGenerator,
  GrantConsentInput,
  RevokeConsentInput,
} from "./consent/consent-engine.index.js";
