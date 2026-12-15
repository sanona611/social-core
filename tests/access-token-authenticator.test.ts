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
  }), { now: () => new Date("2029-01-01T00:00:00.000Z") });

  assert.deepEqual(await authenticator.authenticate({ appId, accessToken: token }), {
    sessionId: "session-1", appId, appUserId, accessExpiresAt: expiresAt,
  });
});

test("access token authentication rejects unknown, expired, malformed and cross-app tokens", async () => {
  const now = () => new Date("2029-01-01T00:00:00.000Z");
  const expired = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId, appUserId, accessExpiresAt: new Date("2028-01-01T00:00:00.000Z"),
  }), { now });
  assert.equal(await expired.authenticate({ appId, accessToken: token }), null);

  const missing = new AccessTokenAuthenticator(repository(null), { now });
  assert.equal(await missing.authenticate({ appId, accessToken: token }), null);
  assert.equal(await missing.authenticate({ appId, accessToken: "short" }), null);

  const crossApp = new AccessTokenAuthenticator(repository({
    sessionId: "session-1", appId: "other-app" as AppId, appUserId, accessExpiresAt: expiresAt,
  }), { now });
  assert.equal(await crossApp.authenticate({ appId, accessToken: token }), null);
});
