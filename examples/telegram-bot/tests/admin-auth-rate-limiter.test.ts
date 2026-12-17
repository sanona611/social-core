import assert from "node:assert/strict";
import test from "node:test";
import { createAdminAuthRateLimiter } from "../src/admin-auth-rate-limiter.js";

test("admin auth limiter blocks after configured failures and resets on success", () => {
  let now = 1000;
  const limiter = createAdminAuthRateLimiter({ maxAttempts: 3, windowMs: 5000, now: () => now });
  assert.equal(limiter.isBlocked("127.0.0.1"), false);
  limiter.recordFailure("127.0.0.1");
  limiter.recordFailure("127.0.0.1");
  assert.equal(limiter.isBlocked("127.0.0.1"), false);
  limiter.recordFailure("127.0.0.1");
  assert.equal(limiter.isBlocked("127.0.0.1"), true);
  limiter.reset("127.0.0.1");
  assert.equal(limiter.isBlocked("127.0.0.1"), false);
});

test("admin auth limiter expires failures and isolates client keys", () => {
  let now = 1000;
  const limiter = createAdminAuthRateLimiter({ maxAttempts: 2, windowMs: 2000, now: () => now });
  limiter.recordFailure("client-a");
  limiter.recordFailure("client-a");
  limiter.recordFailure("client-b");
  assert.equal(limiter.isBlocked("client-a"), true);
  assert.equal(limiter.isBlocked("client-b"), false);
  now += 2001;
  assert.equal(limiter.isBlocked("client-a"), false);
});

test("admin auth limiter validates configuration", () => {
  assert.throws(() => createAdminAuthRateLimiter({ maxAttempts: 0 }), /maxAttempts/);
  assert.throws(() => createAdminAuthRateLimiter({ windowMs: 10 }), /windowMs/);
});
