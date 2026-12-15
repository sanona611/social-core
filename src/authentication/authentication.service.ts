import type { AppId, AppUserId, VerifiedExternalIdentity } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { AppStatusChecker } from "../app-registry/app-registry.types.js";
import type { CredentialVerificationPort, VerifyCredentialInput } from "./credential-verification.types.js";
import type { SessionTokenPair } from "./session.types.js";
import { SessionManagerService } from "./session-manager.service.js";
import { ExternalIdentityRegistryService } from "../external-identity/index.js";
import type { TelegramInitDataReplayStore, TelegramMiniAppVerifier } from "./telegram-mini-app-verifier.js";

export interface AppUserIdGenerator { generate(): AppUserId; }
export interface AuthenticationResult {
  readonly appUserId: AppUserId;
  readonly accountCreated: boolean;
  readonly session: SessionTokenPair;
}

export class AuthenticationService {
  constructor(
    private readonly credentials: CredentialVerificationPort,
    private readonly identities: ExternalIdentityRegistryService,
    private readonly sessions: SessionManagerService,
    private readonly userIds: AppUserIdGenerator,
    private readonly capabilities: AppCapabilityChecker,
    private readonly appStatus: AppStatusChecker,
  ) {}

  async authenticate(input: VerifyCredentialInput): Promise<AuthenticationResult> {
    await this.appStatus.assertActive(input.appId);
    await this.capabilities.assertEnabled(input.appId, "identity");
    const identity = await this.credentials.verify(input);
    return this.completeAuthentication(input.appId, identity);
  }

  async authenticateTelegram(input: {
    readonly appId: AppId;
    readonly initData: string;
    readonly verifier: TelegramMiniAppVerifier;
    readonly replayStore: TelegramInitDataReplayStore;
  }): Promise<AuthenticationResult> {
    await this.appStatus.assertActive(input.appId);
    await this.capabilities.assertEnabled(input.appId, "identity");
    const verified = await input.verifier.verifyOnce(input.initData, input.replayStore);
    const identity: VerifiedExternalIdentity = {
      provider: "telegram",
      issuer: "https://telegram.org",
      subject: verified.subject,
      verifiedAt: verified.authDate,
    };
    return this.completeAuthentication(input.appId, identity);
  }

  private async completeAuthentication(appId: AppId, identity: VerifiedExternalIdentity): Promise<AuthenticationResult> {
    const resolved = await this.identities.resolveOrCreateAccount({
      appId, appUserId: this.userIds.generate(), identity,
    });
    const session = await this.sessions.createSession({ appId, appUserId: resolved.appUserId });
    return { appUserId: resolved.appUserId, accountCreated: resolved.created, session };
  }
}
