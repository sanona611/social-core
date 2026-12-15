import type { AppId, AppUserId } from "../identity/identity.types.js";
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
  ) {}

  async authenticate(input: VerifyCredentialInput): Promise<AuthenticationResult> {
    const identity = await this.credentials.verify(input);
    const resolved = await this.identities.resolveOrCreateAccount({
      appId: input.appId,
      appUserId: this.userIds.generate(),
      identity,
    });
    const session = await this.sessions.createSession({
      appId: input.appId,
      appUserId: resolved.appUserId,
    });
    return { appUserId: resolved.appUserId, accountCreated: resolved.created, session };
  }
}
