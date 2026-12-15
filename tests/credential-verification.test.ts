import test from "node:test";
import assert from "node:assert/strict";
import { CredentialVerificationError, CredentialVerificationService } from "../src/authentication/index.js";
import type { AppId } from "../src/identity/identity.types.js";
import type { CredentialProviderRegistration, VerifiedProviderClaims } from "../src/authentication/credential-verification.types.js";

const appA = "credential-test-app-a" as AppId;
const appB = "credential-test-app-b" as AppId;
const now = new Date("2026-12-15T12:00:00.000Z");
const nonce = "nonce-value-that-is-long-enough";
const validClaims: VerifiedProviderClaims = {
  issuer: "https://issuer.example",
  subject: "provider-subject-123",
  audience: ["social-core-client", "other-client"],
  issuedAt: Math.floor(now.getTime() / 1000) - 30,
  expiresAt: Math.floor(now.getTime() / 1000) + 300,
  nonce,
};

function registration(
  appId: AppId = appA,
  claims: VerifiedProviderClaims = validClaims,
  verify: () => Promise<VerifiedProviderClaims> = async () => claims,
): CredentialProviderRegistration {
  return {
    appId,
    provider: "google",
    issuer: "https://issuer.example",
    audiences: ["social-core-client"],
    verifier: { verify: async () => verify() },
  };
}

function service(...registrations: CredentialProviderRegistration[]): CredentialVerificationService {
  return new CredentialVerificationService(registrations, { now: () => now });
}

const input = { appId: appA, provider: "google" as const, token: "signed-provider-token", expectedNonce: nonce };

test("credential verification accepts only registered app/provider and returns provider subject", async () => {
  const result = await service(registration()).verify(input);
  assert.deepEqual(result, {
    provider: "google", subject: "provider-subject-123", verifiedAt: now,
  });
});

test("credential verification rejects an unregistered app/provider pair", async () => {
  await assert.rejects(service(registration()).verify({ ...input, appId: appB }), CredentialVerificationError);
});

test("credential verification rejects wrong issuer, audience and nonce", async () => {
  for (const claims of [
    { ...validClaims, issuer: "https://attacker.example" },
    { ...validClaims, audience: "untrusted-client" },
    { ...validClaims, nonce: "different-nonce-value-long-enough" },
  ]) {
    await assert.rejects(service(registration(appA, claims)).verify(input), CredentialVerificationError);
  }
});

test("credential verification rejects expired, future-issued and stale credentials", async () => {
  const seconds = Math.floor(now.getTime() / 1000);
  for (const claims of [
    { ...validClaims, expiresAt: seconds - 120 },
    { ...validClaims, issuedAt: seconds + 120 },
    { ...validClaims, issuedAt: seconds - 2_000 },
  ]) {
    await assert.rejects(service(registration(appA, claims)).verify(input), CredentialVerificationError);
  }
});

test("credential verification rejects malformed subjects and invalid token lifetimes", async () => {
  await assert.rejects(
    service(registration(appA, { ...validClaims, subject: " " })).verify(input),
    CredentialVerificationError,
  );
  await assert.rejects(
    service(registration(appA, { ...validClaims, expiresAt: validClaims.issuedAt })).verify(input),
    CredentialVerificationError,
  );
});

test("provider adapter failures are normalized and do not leak verifier errors", async () => {
  const broken = registration(appA, validClaims, async () => { throw new Error("sensitive verifier detail"); });
  await assert.rejects(
    service(broken).verify(input),
    (error: unknown) => error instanceof CredentialVerificationError &&
      !error.message.includes("sensitive verifier detail"),
  );
});

test("duplicate app/provider registrations are rejected", () => {
  assert.throws(() => service(registration(), registration()), CredentialVerificationError);
});

test("token input bounds and nonce requirements are enforced", async () => {
  const verifier = service(registration());
  await assert.rejects(verifier.verify({ ...input, token: "" }), CredentialVerificationError);
  await assert.rejects(verifier.verify({ ...input, token: "x".repeat(16_385) }), CredentialVerificationError);
  await assert.rejects(verifier.verify({ ...input, expectedNonce: "short" }), CredentialVerificationError);
});
