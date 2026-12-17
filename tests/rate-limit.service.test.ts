import assert from "node:assert/strict";
import test from "node:test";
import { RateLimitService } from "../src/rate-limit/rate-limit.service.js";
import { InvalidRateLimitInputError } from "../src/rate-limit/rate-limit.types.js";
import type { RateLimitPersistence } from "../src/rate-limit/rate-limit.types.js";
import type { AppId } from "../src/identity/identity.types.js";

function memoryPersistence() {
  const buckets = new Map<string, { tokens: number; updatedAt: Date; refill: number }>();
  const persistence: RateLimitPersistence = {
    async consume(input) {
      const key = [input.appId, input.policyKey, input.subjectHash].join(":");
      const old = buckets.get(key);
      const elapsed = old ? Math.max(0, (input.now.getTime() - old.updatedAt.getTime()) / 1000) : 0;
      const available = old ? Math.min(input.capacity, old.tokens + elapsed * old.refill) : input.capacity;
      const allowed = available >= input.cost;
      const tokens = allowed ? available - input.cost : available;
      buckets.set(key, { tokens, updatedAt: allowed ? input.now : (old?.updatedAt ?? input.now), refill: input.refillPerSecond });
      return { tokens, updatedAt: allowed ? input.now : (old?.updatedAt ?? input.now), allowed };
    },
  };
  return persistence;
}

test("token bucket allows capacity then denies with retry-after", async () => {
  let now = new Date("2030-01-01T00:00:00.000Z");
  const service = new RateLimitService(memoryPersistence(), () => now);
  const input = { appId: "app" as AppId, policy: { key: "messages.send", capacity: 2, refillPerSecond: 1 }, subject: "user-1" };
  assert.equal((await service.consume(input)).allowed, true);
  assert.equal((await service.consume(input)).allowed, true);
  const denied = await service.consume(input);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSeconds, 1);
  now = new Date(now.getTime() + 1000);
  assert.equal((await service.consume(input)).allowed, true);
});

test("rate limit subjects are isolated by app and policy", async () => {
  const service = new RateLimitService(memoryPersistence());
  const policy = { key: "login", capacity: 1, refillPerSecond: 0.1 };
  const first = await service.consume({ appId: "a" as AppId, policy, subject: "same" });
  const second = await service.consume({ appId: "b" as AppId, policy, subject: "same" });
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
});

test("invalid rate limit policy and cost fail closed", async () => {
  const service = new RateLimitService(memoryPersistence());
  await assert.rejects(() => service.consume({
    appId: "a" as AppId, policy: { key: "bad key", capacity: 2, refillPerSecond: 1 }, subject: "x",
  }), InvalidRateLimitInputError);
  await assert.rejects(() => service.consume({
    appId: "a" as AppId, policy: { key: "valid", capacity: 2, refillPerSecond: 1 }, subject: "x", cost: 3,
  }), InvalidRateLimitInputError);
});


test("rate limit service validates its injected clock", () => {
  assert.throws(() => new RateLimitService(memoryPersistence(), 42 as unknown as () => Date), /clock must be a function/);
  const service = new RateLimitService(memoryPersistence(), () => new Date(Number.NaN));
  return assert.rejects(() => service.consume({
    appId: "a" as AppId, policy: { key: "valid", capacity: 1, refillPerSecond: 1 }, subject: "x",
  }), InvalidRateLimitInputError);
});

test("rate limit service clones timestamps before passing them to persistence", async () => {
  let supplied = new Date("2030-01-01T00:00:00.000Z");
  let persisted: Date | undefined;
  const persistence: RateLimitPersistence = {
    async consume(input) {
      persisted = input.now;
      return { tokens: 0, updatedAt: input.now, allowed: true };
    },
  };
  const service = new RateLimitService(persistence, () => supplied);
  await service.consume({
    appId: "a" as AppId, policy: { key: "valid", capacity: 1, refillPerSecond: 1 }, subject: "x",
  });
  assert.ok(persisted instanceof Date);
  assert.notEqual(persisted, supplied);
  supplied.setTime(supplied.getTime() + 60_000);
  assert.equal(persisted?.getTime(), Date.parse("2030-01-01T00:00:00.000Z"));
});


test("rate limit rejects reset windows outside the Date range before consuming", async () => {
  let calls = 0;
  const persistence: RateLimitPersistence = {
    async consume() {
      calls += 1;
      return { tokens: 0, updatedAt: new Date(0), allowed: false };
    },
  };
  const service = new RateLimitService(persistence, () => new Date("2030-01-01T00:00:00.000Z"));
  await assert.rejects(() => service.consume({
    appId: "a" as AppId,
    policy: { key: "tiny-refill", capacity: 1, refillPerSecond: Number.MIN_VALUE },
    subject: "x",
  }), InvalidRateLimitInputError);
  assert.equal(calls, 0);
});

test("rate limit rejects reset dates that would exceed the Date maximum", async () => {
  let calls = 0;
  const persistence: RateLimitPersistence = {
    async consume() {
      calls += 1;
      return { tokens: 0, updatedAt: new Date(0), allowed: false };
    },
  };
  const service = new RateLimitService(persistence, () => new Date(8_640_000_000_000_000 - 500));
  await assert.rejects(() => service.consume({
    appId: "a" as AppId,
    policy: { key: "edge-date", capacity: 1, refillPerSecond: 1 },
    subject: "x",
  }), InvalidRateLimitInputError);
  assert.equal(calls, 0);
});
