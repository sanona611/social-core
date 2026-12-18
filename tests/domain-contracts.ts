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

void [
  externalIdentity,
  identityProvider,
  identityId,
];
