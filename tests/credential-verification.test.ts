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
  authorizedParty: "social-core-client",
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

function service(
  registrations: CredentialProviderRegistration[],
  consume: (appId: AppId, value: string) => Promise<boolean> = async () => true,
  clock: () => Date = () => now,
): CredentialVerificationService {
  return new CredentialVerificationService(
    registrations,
    { consume },
    { now: clock },
  );
}

const input = { appId: appA, provider: "google" as const, token: "signed-provider-token", expectedNonce: nonce };

test("credential verification accepts only registered app/provider and returns provider subject", async () => {
  const result = await service([registration()]).verify(input);
  assert.deepEqual(result, {
    provider: "google", issuer: "https://issuer.example", subject: "provider-subject-123", verifiedAt: now,
  });
});

test("credential verification rejects an unregistered app/provider pair", async () => {
  await assert.rejects(service([registration()]).verify({ ...input, appId: appB }), CredentialVerificationError);
});

test("credential verification rejects wrong issuer, audience and nonce", async () => {
  for (const claims of [
    { ...validClaims, issuer: "https://attacker.example" },
    { ...validClaims, audience: "untrusted-client" },
    { ...validClaims, nonce: "different-nonce-value-long-enough" },
  ]) {
    await assert.rejects(service([registration(appA, claims)]).verify(input), CredentialVerificationError);
  }
});

test("OIDC authorized party is required and validated for multiple audiences", async () => {
  const invalidClaims = [
    { ...validClaims, authorizedParty: undefined },
    { ...validClaims, authorizedParty: "attacker-client" },
    { ...validClaims, authorizedParty: "other-client" },
    { ...validClaims, audience: ["social-core-client", ""] },
  ];
  for (const claims of invalidClaims) {
    await assert.rejects(
      service([registration(appA, claims as VerifiedProviderClaims)]).verify(input),
      CredentialVerificationError,
    );
  }
  await service([registration()]).verify(input);
});

test("OIDC authorized party is validated when present with a single audience", async () => {
  const singleAudience = { ...validClaims, audience: "social-core-client" };
  await service([registration(appA, singleAudience)]).verify(input);
  await assert.rejects(
    service([registration(appA, { ...singleAudience, authorizedParty: "attacker-client" })]).verify(input),
    CredentialVerificationError,
  );
});

test("credential verification rejects expired, future-issued and stale credentials", async () => {
  const seconds = Math.floor(now.getTime() / 1000);
  for (const claims of [
    { ...validClaims, expiresAt: seconds - 120 },
    { ...validClaims, issuedAt: seconds + 120 },
    { ...validClaims, issuedAt: seconds - 2_000 },
  ]) {
    await assert.rejects(service([registration(appA, claims)]).verify(input), CredentialVerificationError);
  }
});

test("credential verification rejects malformed subjects and invalid token lifetimes", async () => {
  await assert.rejects(
    service([registration(appA, { ...validClaims, subject: " " })]).verify(input),
    CredentialVerificationError,
  );
  await assert.rejects(
    service([registration(appA, { ...validClaims, expiresAt: validClaims.issuedAt })]).verify(input),
    CredentialVerificationError,
  );
});

test("provider adapter failures are normalized and do not leak verifier errors", async () => {
  const broken = registration(appA, validClaims, async () => { throw new Error("sensitive verifier detail"); });
  await assert.rejects(
    service([broken]).verify(input),
    (error: unknown) => error instanceof CredentialVerificationError &&
      !error.message.includes("sensitive verifier detail"),
  );
});

test("nonce is atomically consumed and replay is rejected", async () => {
  let consumed = false;
  const verifier = service([registration()], async (appId, value) => {
    assert.equal(appId, appA);
    assert.equal(value, nonce);
    if (consumed) return false;
    consumed = true;
    return true;
  });
  await verifier.verify(input);
  await assert.rejects(verifier.verify(input), CredentialVerificationError);
});

test("nonce-store failures fail closed", async () => {
  const verifier = service([registration()], async () => { throw new Error("storage unavailable"); });
  await assert.rejects(verifier.verify(input), CredentialVerificationError);
});

test("duplicate app/provider registrations are rejected", () => {
  assert.throws(() => service([registration(), registration()]), CredentialVerificationError);
});

test("token input bounds and nonce requirements are enforced", async () => {
  const verifier = service([registration()]);
  await assert.rejects(verifier.verify({ ...input, token: "" }), CredentialVerificationError);
  await assert.rejects(verifier.verify({ ...input, token: "x".repeat(16_385) }), CredentialVerificationError);
  await assert.rejects(verifier.verify({ ...input, expectedNonce: "short" }), CredentialVerificationError);
});

test("credential verification validates the injected clock before verifier or nonce access", async () => {
  let verifierCalls = 0;
  let nonceCalls = 0;
  const provider = registration(appA, validClaims, async () => {
    verifierCalls += 1;
    return validClaims;
  });
  const invalidClock = service([provider], async () => {
    nonceCalls += 1;
    return true;
  }, () => new Date(Number.NaN));

  await assert.rejects(invalidClock.verify(input), CredentialVerificationError);
  assert.equal(verifierCalls, 0);
  assert.equal(nonceCalls, 0);
});

test("credential verification captures the clock once and returns a defensive date copy", async () => {
  let clockCalls = 0;
  const clockValue = new Date(now);
  const verifier = service([registration()], async () => true, () => {
    clockCalls += 1;
    return clockValue;
  });

  const result = await verifier.verify(input);
  assert.equal(clockCalls, 1);
  assert.notEqual(result.verifiedAt, clockValue);
  assert.equal(result.verifiedAt.getTime(), clockValue.getTime());
});

test("provider registration and nonce-store boundaries are validated at construction", () => {
  const valid = registration();
  const invalidRegistrations = [
    null,
    { ...valid, audiences: null },
    { ...valid, audiences: [" "] },
    { ...valid, verifier: {} },
    { ...valid, issuer: " " },
    { ...valid, appId: " " },
  ];
  for (const invalid of invalidRegistrations) {
    assert.throws(
      () => service([invalid as unknown as CredentialProviderRegistration]),
      CredentialVerificationError,
    );
  }
  assert.throws(
    () => new CredentialVerificationService([valid], {} as never),
    CredentialVerificationError,
  );
});

test("provider registration audience configuration is defensively copied", async () => {
  const audiences = ["social-core-client"];
  const configured = { ...registration(), audiences };
  const verifier = service([configured]);
  audiences[0] = "attacker-client";
  await verifier.verify(input);
});
