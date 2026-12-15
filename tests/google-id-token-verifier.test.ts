import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } from "jose";
import { GoogleIdTokenVerifier } from "../src/authentication/google-id-token-verifier.js";

const issuer = "https://accounts.google.com";
const audience = "social-core-google-test-client";
const nonce = "google-test-nonce-value-long-enough";
const now = Math.floor(Date.now() / 1000);

async function fixture() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "google-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const verifier = new GoogleIdTokenVerifier({ audiences: [audience], jwks });
  const sign = (overrides: Record<string, unknown> = {}) =>
    new SignJWT({
      nonce,
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256", kid: "google-test-key", typ: "JWT" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject("google-stable-subject-123")
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey);

  return { verifier, sign, privateKey };
}

test("Google verifier accepts a correctly signed RS256 ID token and maps OIDC claims", async () => {
  const { verifier, sign } = await fixture();
  const claims = await verifier.verify(await sign({ azp: audience }));
  assert.deepEqual(claims, {
    issuer,
    subject: "google-stable-subject-123",
    audience,
    authorizedParty: audience,
    issuedAt: now,
    expiresAt: now + 300,
    nonce,
  });
});

test("Google verifier rejects invalid signatures", async () => {
  const first = await fixture();
  const second = await fixture();
  await assert.rejects(first.verifier.verify(await second.sign()));
});

test("Google verifier rejects untrusted issuer and audience", async () => {
  const { verifier, privateKey } = await fixture();
  const wrongIssuer = await new SignJWT({ nonce })
    .setProtectedHeader({ alg: "RS256", kid: "google-test-key" })
    .setIssuer("https://attacker.example")
    .setAudience(audience)
    .setSubject("subject")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
  const wrongAudience = await new SignJWT({ nonce })
    .setProtectedHeader({ alg: "RS256", kid: "google-test-key" })
    .setIssuer(issuer)
    .setAudience("attacker-client")
    .setSubject("subject")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
  await assert.rejects(verifier.verify(wrongIssuer));
  await assert.rejects(verifier.verify(wrongAudience));
});

test("Google verifier rejects expired tokens and unsupported signing algorithms", async () => {
  const { verifier } = await fixture();
  const { privateKey } = await generateKeyPair("RS256");
  const expired = await new SignJWT({ nonce })
    .setProtectedHeader({ alg: "RS256", kid: "google-test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject("subject")
    .setIssuedAt(now - 600)
    .setExpirationTime(now - 300)
    .sign(privateKey);
  await assert.rejects(verifier.verify(expired));

  const hsKey = new TextEncoder().encode("test-only-hmac-key-material-at-least-32-bytes");
  const wrongAlgorithm = await new SignJWT({ nonce })
    .setProtectedHeader({ alg: "HS256", kid: "google-test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject("subject")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(hsKey);
  await assert.rejects(verifier.verify(wrongAlgorithm));
});

test("Google verifier enforces required nonce and input bounds", async () => {
  const { verifier } = await fixture();
  await assert.rejects(verifier.verify(""));
  await assert.rejects(verifier.verify("x".repeat(16_385)));
  const { privateKey } = await generateKeyPair("RS256");
  const missingNonce = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "google-test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject("subject")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
  await assert.rejects(verifier.verify(missingNonce));
});

test("Google verifier requires explicit trusted client IDs and bounded clock tolerance", () => {
  assert.throws(() => new GoogleIdTokenVerifier({ audiences: [] }), TypeError);
  assert.throws(() => new GoogleIdTokenVerifier({ audiences: [" "] }), TypeError);
  assert.throws(
    () => new GoogleIdTokenVerifier({ audiences: [audience], clockToleranceSeconds: 301 }),
    TypeError,
  );
});
