import assert from "node:assert/strict";
import test from "node:test";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { SocialCoreRequestContext } from "../src/runtime/request-context.js";
import { SocialCoreRequestGuard } from "../src/runtime/request-guard.js";
import { executeSocialCoreApiRequest } from "../src/api-errors/guarded-api-execution.js";
import { createSocialCoreApiErrorMapper } from "../src/api-errors/default-social-core-errors.js";
import { InvalidMessagingInputError, MessagingPermissionError } from "../src/messaging/messaging.types.js";

const context: SocialCoreRequestContext = Object.freeze({
  principal: Object.freeze({ appId: "app" as AppId, appUserId: "user" as AppUserId, sessionId: "session" }),
  authenticatedAt: "2030-01-01T00:00:00.000Z",
  accessExpiresAt: "2030-01-01T01:00:00.000Z",
});
const input = { appId: "app" as AppId, authorizationHeader: "Bearer token", permission: "messages.send" };

test("guarded API execution returns standardized 401 and never invokes operation", async () => {
  let called = false;
  const guard = new SocialCoreRequestGuard({ create: async () => null }, { authorize: async () => true });
  const result = await executeSocialCoreApiRequest(guard, input, () => { called = true; }, createSocialCoreApiErrorMapper());
  assert.equal(result.status, "error");
  if (result.status === "error") {
    assert.equal(result.error.status, 401);
    assert.equal(result.error.body.error.code, "AUTHENTICATION_REQUIRED");
  }
  assert.equal(called, false);
});

test("guarded API execution returns standardized 403 and never invokes operation", async () => {
  let called = false;
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => false });
  const result = await executeSocialCoreApiRequest(guard, input, () => { called = true; }, createSocialCoreApiErrorMapper());
  assert.equal(result.status, "error");
  if (result.status === "error") assert.equal(result.error.status, 403);
  assert.equal(called, false);
});

test("guarded API execution returns verified context and operation value", async () => {
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => true });
  const result = await executeSocialCoreApiRequest(guard, input, (trusted) => trusted.principal.appUserId, createSocialCoreApiErrorMapper());
  assert.deepEqual(result, { status: "success", context, value: "user" });
});

test("guarded API execution maps known domain errors without leaking their messages", async () => {
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => true });
  const result = await executeSocialCoreApiRequest(guard, input, () => { throw new InvalidMessagingInputError("secret details"); }, createSocialCoreApiErrorMapper());
  assert.equal(result.status, "error");
  if (result.status === "error") {
    assert.equal(result.error.status, 400);
    assert.equal(result.error.body.error.message, "The request is invalid.");
    assert.equal(JSON.stringify(result).includes("secret details"), false);
  }
});

test("guarded API execution redacts unknown errors and maps permission errors", async () => {
  const mapper = createSocialCoreApiErrorMapper();
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => true });
  const unknown = await executeSocialCoreApiRequest(guard, input, () => { throw new Error("private internals"); }, mapper);
  assert.equal(unknown.status, "error");
  if (unknown.status === "error") {
    assert.equal(unknown.error.status, 500);
    assert.equal(JSON.stringify(unknown).includes("private internals"), false);
  }
  const denied = await executeSocialCoreApiRequest(guard, input, () => { throw new MessagingPermissionError(); }, mapper);
  assert.equal(denied.status, "error");
  if (denied.status === "error") assert.equal(denied.error.status, 403);
});

test("integrated rate limit denies before invoking the protected operation", async () => {
  let called = false;
  let subject = "";
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => true });
  const limiter = new (await import("../src/rate-limit/rate-limit.service.js")).RateLimitService({
    consume: async (input) => { subject = input.subjectHash; return { tokens: 0, updatedAt: new Date(), allowed: false }; },
  });
  const result = await executeSocialCoreApiRequest(
    guard, input, () => { called = true; }, createSocialCoreApiErrorMapper(),
    { service: limiter, policy: { key: "messages.send", capacity: 5, refillPerSecond: 1 } },
  );
  assert.equal(result.status, "rate_limited");
  if (result.status === "rate_limited") assert.equal(result.retryAfterSeconds, 1);
  assert.notEqual(subject, "");
  assert.equal(called, false);
});

test("integrated rate limit permits operation when token bucket allows", async () => {
  const guard = new SocialCoreRequestGuard({ create: async () => context }, { authorize: async () => true });
  const limiter = new (await import("../src/rate-limit/rate-limit.service.js")).RateLimitService({
    consume: async () => ({ tokens: 4, updatedAt: new Date(), allowed: true }),
  });
  const result = await executeSocialCoreApiRequest(
    guard, input, (trusted) => trusted.principal.appUserId, createSocialCoreApiErrorMapper(),
    { service: limiter, policy: { key: "messages.send", capacity: 5, refillPerSecond: 1 } },
  );
  assert.deepEqual(result, { status: "success", context, value: "user" });
});
