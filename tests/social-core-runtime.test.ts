import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { createSocialCore } from "../src/runtime/index.js";

function fakePool(end: () => Promise<void>): Pool {
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => { throw new Error("connect should not be called during runtime construction"); },
    end,
  } as unknown as Pool;
}

test("SocialCore factory wires the PostgreSQL service graph without connecting eagerly", async () => {
  let endCalls = 0;
  const runtime = createSocialCore({ pool: fakePool(async () => { endCalls += 1; }) });
  assert.ok(runtime.appRegistry);
  assert.ok(runtime.capabilities);
  assert.ok(runtime.sessions);
  assert.ok(runtime.credentialVerification);
  assert.ok(runtime.authentication);
  assert.ok(runtime.accessTokens);
  assert.ok(runtime.requestContexts);
  assert.ok(runtime.externalIdentities);
  assert.ok(runtime.authorization);
  assert.ok(runtime.profiles);
  assert.ok(runtime.friendships);
  assert.ok(runtime.messaging);
  assert.ok(runtime.notifications);
  assert.ok(runtime.moderation);
  assert.ok(runtime.presence);
  assert.ok(runtime.audit);
  assert.ok(runtime.auditVerification);
  assert.ok(runtime.consent);
  assert.equal(runtime.identityLinking, null);
  await runtime.close();
  assert.equal(endCalls, 0, "caller-owned pools must remain open");
});

test("SocialCore closes an owned pool once", async () => {
  let endCalls = 0;
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; }),
    ownsPool: true,
  });
  await runtime.close();
  await runtime.close();
  assert.equal(endCalls, 1);
});

test("request context exposes only the principal resolved from an authenticated session", async () => {
  const appId = "context-app" as import("../src/identity/identity.types.js").AppId;
  const appUserId = "trusted-user" as import("../src/identity/identity.types.js").AppUserId;
  const expiresAt = new Date("2035-01-01T00:00:00.000Z");
  const runtime = createSocialCore({ pool: fakePool(async () => {}), now: () => new Date("2030-01-01T00:00:00.000Z") });
  runtime.accessTokens.authenticate = async () => ({
    sessionId: "trusted-session", appId, appUserId, accessExpiresAt: expiresAt,
  });
  const context = await runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) });
  assert.deepEqual(context?.principal, { appId, appUserId, sessionId: "trusted-session" });
  assert.equal(context?.authenticatedAt.toISOString(), "2030-01-01T00:00:00.000Z");
  assert.equal(context?.accessExpiresAt.toISOString(), expiresAt.toISOString());
  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(context?.principal), true);
  await runtime.close();
});

test("request context returns null when access-token authentication fails", async () => {
  const appId = "context-app" as import("../src/identity/identity.types.js").AppId;
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  runtime.accessTokens.authenticate = async () => null;
  assert.equal(await runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) }), null);
  await runtime.close();
});
