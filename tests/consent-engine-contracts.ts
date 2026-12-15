import type { AppId, GlobalUserId } from "../src/identity/identity.types.js";
import type {
  ConsentAuditEvent,
  GrantConsentInput,
  RevokeConsentInput,
} from "../src/consent/consent-engine.index.js";
import type { ShareablePermission } from "../src/consent/consent.types.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type MessagesCannotBeGranted = Assert<
  IsAssignable<"messages", ShareablePermission> extends false ? true : false
>;
type ConversationsCannotBeGranted = Assert<
  IsAssignable<"conversations", ShareablePermission> extends false ? true : false
>;
type GrantRequiresPolicyVersion = Assert<
  IsAssignable<
    Omit<GrantConsentInput, "policyVersion">,
    GrantConsentInput
  > extends false ? true : false
>;
type RevokeRequiresExactConsentId = Assert<
  IsAssignable<
    Omit<RevokeConsentInput, "consentId">,
    RevokeConsentInput
  > extends false ? true : false
>;

declare const appId: AppId;
declare const globalUserId: GlobalUserId;
const permission: ShareablePermission = "profile.display_name";
const event: ConsentAuditEvent = {
  type: "consent.granted",
  consentId: "consent-id",
  globalUserId,
  sourceAppId: appId,
  targetAppId: appId,
  permission,
  policyVersion: "1",
  occurredAt: new Date(),
};
void event;
