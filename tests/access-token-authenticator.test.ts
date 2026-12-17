import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AccessTokenAuthenticator, type AccessTokenAuthenticationPort } from "../src/authentication/access-token-authenticator.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "test-app" as AppId;
const appUserId = "user-1" as AppUserId;
const token = "a".repeat(43);
const hash = createHash("sha256").update(token).digest("hex");
const expiresAt = new Date("2030-01-01T00:00:00.000Z");
const allowCapabilities = { async assertEnabled(_appId: AppId, capability: string) { assert.equal(capability, "identity"); }, async isEnabled() { return true; } };

function repository(session: {
  sessionId: string; appId: AppId; appUserId: AppUserId; accessExpiresAt: Date;
} | null): AccessTokenAuthenticationPort {
  return {
    async findActiveSessionByAccessTokenHash(input) {
      assert.equal(input.appId, appId);
      assert.equal(input.accessTokenHash, hash);
      return session;
    },
  };
}

test("access token authentication returns the active, unexpired app session", async () => {
  const authenticator = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId, appUserId, accessExpiresAt: expiresAt,
  }), { now: () => new Date("2029-01-01T00:00:00.000Z") }, allowCapabilities, { async assertActive() {} });

  assert.deepEqual(await authenticator.authenticate({ appId, accessToken: token }), {
    sessionId: "session-1", appId, appUserId, accessExpiresAt: expiresAt,
  });
});

test("access token authentication rejects unknown, expired, malformed and cross-app tokens", async () => {
  const now = () => new Date("2029-01-01T00:00:00.000Z");
  const expired = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId, appUserId, accessExpiresAt: new Date("2028-01-01T00:00:00.000Z"),
  }), { now }, allowCapabilities, { async assertActive() {} });
  assert.equal(await expired.authenticate({ appId, accessToken: token }), null);

  const missing = new AccessTokenAuthenticator(repository(null), { now }, allowCapabilities, { async assertActive() {} });
  assert.equal(await missing.authenticate({ appId, accessToken: token }), null);
  assert.equal(await missing.authenticate({ appId, accessToken: "short" }), null);

  const crossApp = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId: "other-app" as AppId, appUserId, accessExpiresAt: expiresAt,
  }), { now }, allowCapabilities, { async assertActive() {} });
  assert.equal(await crossApp.authenticate({ appId, accessToken: token }), null);
});

test("access token authentication denies disabled identity before persistence lookup", async () => {
  let queried = false;
  const persistence = { async findActiveSessionByAccessTokenHash() { queried = true; return null; } };
  const denied = { async assertEnabled() { throw Object.assign(new Error("disabled"), { code: "APP_CAPABILITY_DISABLED" }); }, async isEnabled() { return false; } };
  const authenticator = new AccessTokenAuthenticator(persistence, {}, denied, { async assertActive() {} });
  await assert.rejects(() => authenticator.authenticate({ appId, accessToken: token }), { code: "APP_CAPABILITY_DISABLED" });
  assert.equal(queried, false);
});

test("access token authentication blocks suspended apps before persistence lookup", async () => {
 let queried = false;
 const suspended = { async assertActive() { throw Object.assign(new Error("suspended"), { code: "APP_SUSPENDED" }); } };
 const authenticator = new AccessTokenAuthenticator({ async findActiveSessionByAccessTokenHash() { queried = true; return null; } }, {}, allowCapabilities, suspended);
 await assert.rejects(() => authenticator.authenticate({ appId, accessToken: token }), { code: "APP_SUSPENDED" });
 assert.equal(queried, false);
});


test("access token authentication rejects an invalid clock before persistence lookup", async () => {
  let queried = false;
  const authenticator = new AccessTokenAuthenticator({
    async findActiveSessionByAccessTokenHash() { queried = true; return null; },
  }, { now: () => new Date(Number.NaN) }, allowCapabilities, { async assertActive() {} });
  await assert.rejects(() => authenticator.authenticate({ appId, accessToken: token }), /clock must return a valid Date/);
  assert.equal(queried, false);
});

test("access token authentication rejects malformed persisted expiry values", async () => {
  const malformed = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId, appUserId, accessExpiresAt: new Date(Number.NaN),
  }), { now: () => new Date("2029-01-01T00:00:00.000Z") }, allowCapabilities, { async assertActive() {} });
  assert.equal(await malformed.authenticate({ appId, accessToken: token }), null);
});
