import type {
  AppAccount,
  AppId,
  AppUserId,
  ConsentDecision,
  GlobalIdentity,
  GlobalUserId,
  IdentityId,
  IdentityProvider,
  ShareablePermission,
  SharingConsent,
  VerifiedExternalIdentity,
} from "../src/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type PlainStringIsNotAppId = Assert<IsAssignable<string, AppId> extends false ? true : false>;
type AppIdIsNotGlobalUserId = Assert<IsAssignable<AppId, GlobalUserId> extends false ? true : false>;
type AppUserIdIsNotAppId = Assert<IsAssignable<AppUserId, AppId> extends false ? true : false>;
type MessagesAreNeverShareable = Assert<IsAssignable<"messages", ShareablePermission> extends false ? true : false>;
type ConversationsAreNeverShareable = Assert<IsAssignable<"conversations", ShareablePermission> extends false ? true : false>;
type ProfileNameIsShareable = Assert<IsAssignable<"profile.display_name", ShareablePermission>>;

declare const appId: AppId;
declare const appUserId: AppUserId;
declare const globalUserId: GlobalUserId;
declare const identityId: IdentityId;

const standaloneAccount: AppAccount = {
  id: appUserId,
  appId,
  globalUserId: null,
  createdAt: new Date(),
};

const linkedAccount: AppAccount = {
  id: appUserId,
  appId,
  globalUserId,
  createdAt: new Date(),
};

const globalIdentity: GlobalIdentity = {
  id: globalUserId,
  createdAt: new Date(),
};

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
  standaloneAccount,
  linkedAccount,
  globalIdentity,
  externalIdentity,
  identityProvider,
  identityId,
  sharingConsent,
  consentDecision,
];
