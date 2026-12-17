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
    if (typeof this.now !== "function" ||
        !Number.isSafeInteger(this.clockSkew) || this.clockSkew < 0 ||
        !Number.isSafeInteger(this.maxTokenAge) || this.maxTokenAge < 1) {
      throw new CredentialVerificationError("Invalid credential verification time configuration.");
    }
    if (!Array.isArray(registrations) ||
        !this.nonces || typeof this.nonces.consume !== "function") {
      throw new CredentialVerificationError("Provider registrations and a nonce store are required.");
    }

    for (const registration of registrations) {
      if (!registration || typeof registration !== "object" ||
          typeof registration.appId !== "string" || !registration.appId.trim() || registration.appId.length > 128 ||
          typeof registration.provider !== "string" || !registration.provider.trim() || registration.provider.length > 64 ||
          typeof registration.issuer !== "string" || !registration.issuer.trim() || registration.issuer.length > 2048 ||
          !Array.isArray(registration.audiences) || registration.audiences.length === 0 ||
          registration.audiences.length > 32 ||
          registration.audiences.some((audience: unknown) => typeof audience !== "string" ||
            !audience.trim() || audience.length > 2048) ||
          !registration.verifier || typeof registration.verifier.verify !== "function") {
        throw new CredentialVerificationError("Provider registration is incomplete.");
      }
      const key = this.registrationKey(registration.appId, registration.provider);
      if (this.providers.has(key)) {
        throw new CredentialVerificationError("Duplicate provider registration for application.");
      }
      this.providers.set(key, Object.freeze({
        ...registration,
        audiences: Object.freeze([...registration.audiences]),
      }));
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

    // Capture one trusted instant for both claim validation and the resulting identity.
    const now = this.currentTime();
    let claims: VerifiedProviderClaims;
    try {
      claims = await registration.verifier.verify(input.token);
    } catch {
      throw new CredentialVerificationError();
    }

    this.validateClaims(claims, registration.issuer, registration.audiences, input.expectedNonce, now);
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
      verifiedAt: now,
    };
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new CredentialVerificationError("Credential verification clock returned an invalid date.");
    }
    return new Date(value.getTime());
  }

  private validateClaims(
    claims: VerifiedProviderClaims,
    expectedIssuer: string,
    expectedAudiences: readonly string[],
    expectedNonce: string,
    now: Date,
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

    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (claims.expiresAt <= nowSeconds - this.clockSkew ||
        claims.issuedAt > nowSeconds + this.clockSkew ||
        claims.issuedAt < nowSeconds - this.maxTokenAge - this.clockSkew ||
        claims.expiresAt <= claims.issuedAt) {
      throw new CredentialVerificationError();
    }
  }

  private registrationKey(appId: string, provider: string): string {
    return JSON.stringify([appId, provider]);
  }
}
