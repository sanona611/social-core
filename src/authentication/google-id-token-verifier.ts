import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload,
} from "jose";
import type { ProviderTokenVerifier, VerifiedProviderClaims } from "./credential-verification.types.js";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"] as const;
const GOOGLE_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";

export interface GoogleIdTokenVerifierOptions {
  /** OAuth 2.0 client IDs accepted by this relying application. */
  readonly audiences: readonly string[];
  /** Override only for controlled tests or an explicitly trusted Google-compatible deployment. */
  readonly jwks?: JWTVerifyGetKey;
  readonly clockToleranceSeconds?: number;
}

/**
 * Verifies Google OpenID Connect ID tokens using Google's rotating public JWKS.
 * The configured audiences must match the audiences registered in CredentialVerificationService.
 */
export class GoogleIdTokenVerifier implements ProviderTokenVerifier {
  private readonly audiences: readonly string[];
  private readonly keySet: JWTVerifyGetKey;
  private readonly clockTolerance: number;

  constructor(options: GoogleIdTokenVerifierOptions) {
    if (!options.audiences.length ||
        options.audiences.some((audience) => typeof audience !== "string" || !audience.trim())) {
      throw new TypeError("At least one valid Google OAuth client ID is required.");
    }
    const tolerance = options.clockToleranceSeconds ?? 60;
    if (!Number.isSafeInteger(tolerance) || tolerance < 0 || tolerance > 300) {
      throw new TypeError("Google ID token clock tolerance must be between 0 and 300 seconds.");
    }

    this.audiences = [...new Set(options.audiences)];
    this.keySet = options.jwks ?? createRemoteJWKSet(new URL(GOOGLE_JWKS_URI));
    this.clockTolerance = tolerance;
  }

  async verify(token: string): Promise<VerifiedProviderClaims> {
    if (typeof token !== "string" || token.length < 1 || token.length > 16_384) {
      throw new TypeError("Invalid Google ID token.");
    }

    const { payload } = await jwtVerify(token, this.keySet, {
      algorithms: ["RS256"],
      issuer: [...GOOGLE_ISSUERS],
      audience: [...this.audiences],
      requiredClaims: ["iss", "sub", "aud", "exp", "iat", "nonce"],
      clockTolerance: this.clockTolerance,
    });

    return this.toVerifiedClaims(payload);
  }

  private toVerifiedClaims(payload: JWTPayload): VerifiedProviderClaims {
    if (typeof payload.iss !== "string" ||
        typeof payload.sub !== "string" ||
        typeof payload.exp !== "number" ||
        typeof payload.iat !== "number" ||
        typeof payload.nonce !== "string" ||
        (typeof payload.aud !== "string" &&
         (!Array.isArray(payload.aud) ||
          !payload.aud.every((audience) => typeof audience === "string"))) ||
        (payload.azp !== undefined && typeof payload.azp !== "string")) {
      throw new TypeError("Google ID token claims are malformed.");
    }

    return {
      issuer: payload.iss,
      subject: payload.sub,
      audience: payload.aud as string | readonly string[],
      ...(typeof payload.azp === "string" ? { authorizedParty: payload.azp } : {}),
      expiresAt: payload.exp,
      issuedAt: payload.iat,
      nonce: payload.nonce,
    };
  }
}
