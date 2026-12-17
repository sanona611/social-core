import assert from "node:assert/strict";
import test from "node:test";
import { createBoundedExpiringMap } from "../src/bounded-expiring-map.js";

test("expires entries after their TTL", () => {
  let now = 1_000;
  const cache = createBoundedExpiringMap<string, string>({ maxEntries: 5, ttlMs: 100, now: () => now });
  cache.set("session", "token");
  assert.equal(cache.get("session"), "token");
  now = 1_100;
  assert.equal(cache.get("session"), undefined);
  assert.equal(cache.size, 0);
});

test("evicts least recently used entries when capacity is reached", () => {
  const cache = createBoundedExpiringMap<number, string>({ maxEntries: 2, ttlMs: 10_000, now: () => 1_000 });
  cache.set(1, "one");
  cache.set(2, "two");
  assert.equal(cache.get(1), "one");
  cache.set(3, "three");
  assert.equal(cache.get(2), undefined);
  assert.equal(cache.get(1), "one");
  assert.equal(cache.get(3), "three");
});

test("refreshing an existing key does not consume another slot", () => {
  const cache = createBoundedExpiringMap<string, number>({ maxEntries: 1, ttlMs: 10_000, now: () => 1_000 });
  cache.set("key", 1);
  cache.set("key", 2);
  assert.equal(cache.size, 1);
  assert.equal(cache.get("key"), 2);
});

test("rejects invalid capacity and TTL configuration", () => {
  assert.throws(() => createBoundedExpiringMap({ maxEntries: 0, ttlMs: 100 }), /maxEntries/);
  assert.throws(() => createBoundedExpiringMap({ maxEntries: 1, ttlMs: 0 }), /ttlMs/);
});

test("rejects an invalid clock and non-finite clock readings", () => {
  assert.throws(() => createBoundedExpiringMap({ maxEntries: 1, ttlMs: 100, now: 1 as never }), /now must be a function/);
  const cache = createBoundedExpiringMap<string, string>({ maxEntries: 1, ttlMs: 100, now: () => Number.NaN });
  assert.throws(() => cache.set("key", "value"), /finite number/);
  assert.throws(() => cache.get("key"), /finite number/);
  assert.throws(() => cache.size, /finite number/);
});

test("rejects expiration overflow without evicting existing entries", () => {
  let now = 0;
  const cache = createBoundedExpiringMap<string, string>({ maxEntries: 1, ttlMs: Number.MAX_VALUE, now: () => now });
  cache.set("existing", "kept");
  now = Number.MAX_VALUE;
  assert.throws(() => cache.set("new", "value"), /expiration must be finite/);
  now = 0;
  assert.equal(cache.get("existing"), "kept");
  assert.equal(cache.size, 1);
});
