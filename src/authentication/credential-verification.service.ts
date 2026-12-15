import type { VerifiedExternalIdentity } from "../identity/identity.types.js";
import {
  CredentialVerificationError,
  type CredentialProviderRegistration,
  type CredentialVerificationOptions,
  type CredentialNonceStore,
  type VerifyCredentialInput,
  type VerifiedProviderClaims,
} from "./credential-verification.types.js";

const DEFAULT_CLOCK_SKEW_SECONDS = 60;
const DEFAULT_MAX_TOKEN_AGE_SECONDS = 10 * 60;

export class CredentialVerificationService {
  private readonly now: () => Date;
  private readonly clockSkew: number;
  private readonly maxTokenAge: number;
  private readonly providers = new Map<string, CredentialProviderRegistration>();

  constructor(
    registrations: readonly CredentialProviderRegistration[],
    private readonly nonces: CredentialNonceStore,
    options: CredentialVerificationOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.clockSkew = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
    this.maxTokenAge = options.maxTokenAgeSeconds ?? DEFAULT_MAX_TOKEN_AGE_SECONDS;
    if (!Number.isSafeInteger(this.clockSkew) || this.clockSkew < 0 ||
        !Number.isSafeInteger(this.maxTokenAge) || this.maxTokenAge < 1) {
      throw new CredentialVerificationError("Invalid credential verification time configuration.");
    }

    for (const registration of registrations) {
      if (!registration.appId || !registration.provider || !registration.issuer.trim() ||
          registration.audiences.length === 0 ||
          registration.audiences.some((audience) => !audience.trim())) {
        throw new CredentialVerificationError("Provider registration is incomplete.");
      }
      const key = this.registrationKey(registration.appId, registration.provider);
      if (this.providers.has(key)) {
        throw new CredentialVerificationError("Duplicate provider registration for application.");
      }
      this.providers.set(key, {
        ...registration,
        audiences: [...registration.audiences],
      });
    }
  }

  async verify(input: VerifyCredentialInput): Promise<VerifiedExternalIdentity> {
    if (!input.appId || !input.provider || typeof input.token !== "string" ||
        input.token.length < 1 || input.token.length > 16_384 ||
        typeof input.expectedNonce !== "string" || input.expectedNonce.length < 16 ||
        input.expectedNonce.length > 512) {
      throw new CredentialVerificationError();
    }

    const registration = this.providers.get(this.registrationKey(input.appId, input.provider));
    if (!registration) throw new CredentialVerificationError();

    let claims: VerifiedProviderClaims;
    try {
      claims = await registration.verifier.verify(input.token);
    } catch {
      throw new CredentialVerificationError();
    }

    this.validateClaims(claims, registration.issuer, registration.audiences, input.expectedNonce);
    let consumed: boolean;
    try {
      consumed = await this.nonces.consume(input.appId, input.expectedNonce);
    } catch {
      throw new CredentialVerificationError();
    }
    if (!consumed) throw new CredentialVerificationError();

    return {
      provider: input.provider,
      issuer: claims.issuer,
      subject: claims.subject,
      verifiedAt: this.now(),
    };
  }

  private validateClaims(
    claims: VerifiedProviderClaims,
    expectedIssuer: string,
    expectedAudiences: readonly string[],
    expectedNonce: string,
  ): void {
    if (!claims || typeof claims !== "object" ||
        claims.issuer !== expectedIssuer ||
        typeof claims.subject !== "string" || claims.subject.trim().length === 0 ||
        claims.subject.length > 1024 ||
        typeof claims.expiresAt !== "number" || !Number.isFinite(claims.expiresAt) ||
        typeof claims.issuedAt !== "number" || !Number.isFinite(claims.issuedAt) ||
        typeof claims.nonce !== "string" || claims.nonce !== expectedNonce) {
      throw new CredentialVerificationError();
    }

    const audiences = typeof claims.audience === "string" ? [claims.audience] : claims.audience;
    if (!Array.isArray(audiences) ||
        audiences.length === 0 ||
        audiences.some((audience) => typeof audience !== "string" || audience.length === 0) ||
        !audiences.some((audience) => expectedAudiences.includes(audience))) {
      throw new CredentialVerificationError();
    }

    // OIDC Core: azp must be checked when present and is required for multiple audiences.
    if (audiences.length > 1 && !claims.authorizedParty) {
      throw new CredentialVerificationError();
    }
    if (claims.authorizedParty !== undefined &&
        (typeof claims.authorizedParty !== "string" ||
         !expectedAudiences.includes(claims.authorizedParty) ||
         !audiences.includes(claims.authorizedParty))) {
      throw new CredentialVerificationError();
    }

    const now = Math.floor(this.now().getTime() / 1000);
    if (claims.expiresAt <= now - this.clockSkew ||
        claims.issuedAt > now + this.clockSkew ||
        claims.issuedAt < now - this.maxTokenAge - this.clockSkew ||
        claims.expiresAt <= claims.issuedAt) {
      throw new CredentialVerificationError();
    }
  }

  private registrationKey(appId: string, provider: string): string {
    return JSON.stringify([appId, provider]);
  }
}
