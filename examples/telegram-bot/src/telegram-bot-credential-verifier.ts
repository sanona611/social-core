import { createHmac, timingSafeEqual } from "node:crypto";
import type { ProviderTokenVerifier, VerifiedProviderClaims } from "@social-core/core";

interface AssertionPayload {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  nonce: string;
}

export class TelegramBotCredentialVerifier implements ProviderTokenVerifier {
  constructor(private readonly secret: string) {
    if (Buffer.byteLength(secret) < 32) {
      throw new Error("BOT_ASSERTION_SECRET must contain at least 32 bytes.");
    }
  }

  async verify(token: string): Promise<VerifiedProviderClaims> {
    const [payloadPart, signaturePart, extra] = token.split(".");
    if (!payloadPart || !signaturePart || extra !== undefined) throw new Error("Invalid assertion.");

    const expected = createHmac("sha256", this.secret).update(payloadPart).digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(signaturePart, "base64url");
    } catch {
      throw new Error("Invalid assertion signature.");
    }
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new Error("Invalid assertion signature.");
    }

    let payload: AssertionPayload;
    try {
      payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as AssertionPayload;
    } catch {
      throw new Error("Invalid assertion payload.");
    }

    if (payload.iss !== "https://telegram.org" ||
        payload.aud !== "social-playground" ||
        !/^\d{1,24}$/.test(payload.sub) ||
        typeof payload.iat !== "number" ||
        typeof payload.exp !== "number" ||
        typeof payload.nonce !== "string") {
      throw new Error("Invalid assertion claims.");
    }

    return {
      issuer: payload.iss,
      subject: payload.sub,
      audience: payload.aud,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
      nonce: payload.nonce,
    };
  }
}

export function signTelegramBotAssertion(input: {
  telegramUserId: number;
  nonce: string;
  secret: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AssertionPayload = {
    iss: "https://telegram.org",
    sub: String(input.telegramUserId),
    aud: "social-playground",
    iat: now,
    exp: now + 120,
    nonce: input.nonce,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", input.secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}
