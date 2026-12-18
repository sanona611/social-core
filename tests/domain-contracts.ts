import type {
  AppId,
  AppUserId,
  IdentityId,
  IdentityProvider,
  VerifiedExternalIdentity,
} from "../src/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type PlainStringIsNotAppId = Assert<IsAssignable<string, AppId> extends false ? true : false>;
type AppUserIdIsNotAppId = Assert<IsAssignable<AppUserId, AppId> extends false ? true : false>;

declare const appId: AppId;
declare const appUserId: AppUserId;
declare const identityId: IdentityId;

const externalIdentity: VerifiedExternalIdentity = {
  provider: "telegram",
  issuer: "https://telegram.org",
  subject: "provider-subject-is-not-a-socialcore-id",
  verifiedAt: new Date(),
};

const identityProvider: IdentityProvider = "custom-oidc";

const sharingConsent: SharingConsent = {
  id: "consent-id",
  globalUserId,
  sourceAppId: appId,
  targetAppId: appId,
  permission: "profile.display_name",
  grantedAt: new Date(),
  revokedAt: null,
  policyVersion: "1",
};

const consentDecision: ConsentDecision = {
  allowed: false,
  consentId: null,
};

void [
  externalIdentity,
  identityProvider,
  identityId,
];
