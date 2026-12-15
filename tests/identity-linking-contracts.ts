import type {
  AppId,
  AppUserId,
  GlobalUserId,
} from "../src/identity/identity.types.js";
import type {
  AccountOwnershipProof,
  IdentityLinkAuditEvent,
  LinkAccountsInput,
} from "../src/identity-linking/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type ProofRequiresAppId = Assert<
  IsAssignable<string, AccountOwnershipProof["appId"]> extends false ? true : false
>;
type ProofRequiresAppUserId = Assert<
  IsAssignable<string, AccountOwnershipProof["appUserId"]> extends false ? true : false
>;
type GlobalIdIsNotAppId = Assert<
  IsAssignable<GlobalUserId, AppId> extends false ? true : false
>;
type LinkRequiresExplicitConfirmation = Assert<
  IsAssignable<{ first: AccountOwnershipProof; second: AccountOwnershipProof }, LinkAccountsInput> extends false
    ? true
    : false
>;

declare const appId: AppId;
declare const appUserId: AppUserId;
declare const globalUserId: GlobalUserId;
const proof: AccountOwnershipProof = { appId, appUserId, token: "opaque-single-use-token" };
const event: IdentityLinkAuditEvent = {
  type: "identity.accounts_linked",
  globalUserId,
  accounts: [
    { appId, appUserId },
    { appId, appUserId },
  ],
  occurredAt: new Date(),
};
void [proof, event];
