import assert from "node:assert/strict";
import test from "node:test";
import { NotificationOutboxWorker } from "../src/notifications/notification-outbox-worker.js";
import type { NotificationOutboxEvent, NotificationPort } from "../src/notifications/notifications.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "worker-app" as AppId;
const userId = "worker-user" as AppUserId;
const event = (attempts = 1): NotificationOutboxEvent => ({
  eventId: "event-1", appId, eventKey: "key-1", recipientId: userId,
  eventType: "message.received", payload: {}, createdAt: new Date(0), attempts, leaseToken: "lease-1",
});

function portFor(events: readonly NotificationOutboxEvent[]) {
  const calls: Array<{ method: string; input?: unknown }> = [];
  const port = {
    async claimNotificationOutbox() { calls.push({ method: "claim" }); return events; },
    async renewNotificationOutboxLease(input: unknown) { calls.push({ method: "renew", input }); return true; },
    async completeNotificationOutbox(input: unknown) { calls.push({ method: "complete", input }); return true; },
    async failNotificationOutbox(input: unknown) { calls.push({ method: "fail", input }); return true; },
  } as unknown as NotificationPort;
  return { port, calls };
}

test("outbox worker delivers and acknowledges using the claimed lease token", async () => {
  const { port, calls } = portFor([event()]);
  let delivered = 0;
  const worker = new NotificationOutboxWorker(port, {
    handler: async item => { assert.equal(item.eventId, "event-1"); delivered += 1; },
    now: () => new Date(1000),
  });
  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 1, retried: 0, deadLettered: 0, leaseLost: 0,
  });
  assert.equal(delivered, 1);
  assert.deepEqual(calls.map(call => call.method), ["claim", "renew", "complete"]);
  assert.deepEqual(calls[1]?.input, { eventId: "event-1", leaseToken: "lease-1", now: new Date(1000), lockUntil: new Date(61_000) });
  assert.deepEqual(calls[2]?.input, { eventId: "event-1", leaseToken: "lease-1", now: new Date(1000) });
});

test("outbox worker applies capped exponential retry backoff with jitter", async () => {
  const { port, calls } = portFor([event(2)]);
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { throw new Error("provider secret details"); },
    now: () => new Date(1000), retryBaseMs: 100, retryMaxMs: 500, random: () => 0,
  });
  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 0, retried: 1, deadLettered: 0, leaseLost: 0,
  });
  const failure = calls[2]?.input as { availableAt: Date; error: string; deadLetter: boolean };
  assert.equal(failure.availableAt.getTime(), 1100);
  assert.equal(failure.error, "Error");
  assert.equal(failure.deadLetter, false);
});

test("outbox worker dead-letters after the configured maximum attempts", async () => {
  const { port, calls } = portFor([event(3)]);
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { throw new Error("delivery failed"); },
    now: () => new Date(1000), maxAttempts: 3, random: () => 0,
  });
  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 0, retried: 0, deadLettered: 1, leaseLost: 0,
  });
  assert.equal((calls[2]?.input as { deadLetter: boolean }).deadLetter, true);
});

test("outbox worker reports a lost lease when acknowledgement is rejected", async () => {
  const { port } = portFor([event()]);
  const fencedPort = {
    claimNotificationOutbox: port.claimNotificationOutbox.bind(port),
    completeNotificationOutbox: async () => false,
    failNotificationOutbox: port.failNotificationOutbox.bind(port),
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(fencedPort, { handler: async () => {} });
  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 1,
  });
});


test("outbox worker skips delivery when a claimed lease cannot be renewed", async () => {
  const { port } = portFor([event()]);
  let delivered = 0;
  const fencedPort = {
    claimNotificationOutbox: port.claimNotificationOutbox.bind(port),
    renewNotificationOutboxLease: async () => false,
    completeNotificationOutbox: port.completeNotificationOutbox.bind(port),
    failNotificationOutbox: port.failNotificationOutbox.bind(port),
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(fencedPort, { handler: async () => { delivered += 1; } });
  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 1,
  });
  assert.equal(delivered, 0);
});

test("outbox worker stop waits for the active batch and prevents another poll", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  let claims = 0;
  const port = {
    async claimNotificationOutbox() { claims += 1; return [event()]; },
    async completeNotificationOutbox() { return true; },
    async failNotificationOutbox() { return true; },
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { started(); await gate; }, pollIntervalMs: 10,
  });
  const running = worker.start();
  await began;
  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([running, stopping]);
  assert.equal(stopped, true);
  assert.equal(claims, 1);
  assert.equal(await worker.start(), undefined);
  assert.deepEqual(await worker.runOnce(), { claimed: 0, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 0 });
});

test("outbox worker rejects unsafe configuration", () => {
  const { port } = portFor([]);
  assert.throws(() => new NotificationOutboxWorker(port, {
    handler: async () => {}, maxAttempts: 0,
  }), /configuration/);
});

test("concurrent runOnce calls share one claimed batch", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  let claims = 0;
  const port = {
    async claimNotificationOutbox() { claims += 1; return [event()]; },
    async completeNotificationOutbox() { return true; },
    async failNotificationOutbox() { return true; },
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { started(); await gate; },
  });
  const first = worker.runOnce();
  await began;
  const second = worker.runOnce();
  assert.equal(first, second);
  release();
  assert.deepEqual(await Promise.all([first, second]), [
    { claimed: 1, delivered: 1, retried: 0, deadLettered: 0, leaseLost: 0 },
    { claimed: 1, delivered: 1, retried: 0, deadLettered: 0, leaseLost: 0 },
  ]);
  assert.equal(claims, 1);
});

test("stop waits for a directly invoked runOnce batch", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { started = resolve; });
  const { port } = portFor([event()]);
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { started(); await gate; },
  });
  const batch = worker.runOnce();
  await began;
  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([batch, stopping]);
  assert.equal(stopped, true);
});


test("outbox worker does not consume injected jitter during construction", async () => {
  const { port, calls } = portFor([event()]);
  let randomCalls = 0;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { throw new Error("delivery failed"); },
    now: () => new Date(1000), retryBaseMs: 100, random: () => { randomCalls += 1; return 0; },
  });
  assert.equal(randomCalls, 0);
  await worker.runOnce();
  assert.equal(randomCalls, 1);
  assert.equal((calls[2]?.input as { availableAt: Date }).availableAt.getTime(), 1050);
});

test("outbox worker rejects an invalid jitter value without persisting an invalid retry time", async () => {
  const { port, calls } = portFor([event()]);
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { throw new Error("delivery failed"); },
    random: () => 1,
  });
  await assert.rejects(worker.runOnce(), /random source must return a value/);
  assert.deepEqual(calls.map(call => call.method), ["claim", "renew"]);
});

test("outbox worker schedules retry when delivery succeeded but acknowledgement failed", async () => {
  const calls: string[] = [];
  let deliveries = 0;
  const port = {
    async claimNotificationOutbox() { calls.push("claim"); return [event()]; },
    async completeNotificationOutbox() { calls.push("complete"); throw new Error("temporary database failure"); },
    async failNotificationOutbox(input: unknown) {
      calls.push("fail");
      const failure = input as { deadLetter: boolean; availableAt: Date };
      assert.equal(failure.deadLetter, false);
      assert.ok(failure.availableAt instanceof Date);
      return true;
    },
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { deliveries += 1; },
    now: () => new Date(1000),
    random: () => 0,
    retryBaseMs: 100,
  });

  assert.deepEqual(await worker.runOnce(), {
    claimed: 1, delivered: 0, retried: 1, deadLettered: 0, leaseLost: 0,
  });
  assert.equal(deliveries, 1);
  assert.deepEqual(calls, ["claim", "complete", "fail"]);
});

test("outbox worker aborts the batch when retry persistence fails and leaves later claims for lease recovery", async () => {
  const calls: string[] = [];
  let handled = 0;
  const port = {
    async claimNotificationOutbox() { calls.push("claim"); return [event(), { ...event(), eventId: "event-2" }]; },
    async completeNotificationOutbox() { calls.push("complete"); return true; },
    async failNotificationOutbox() { calls.push("fail"); throw new Error("database unavailable"); },
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => { handled += 1; throw new Error("provider unavailable"); },
    now: () => new Date(1000),
    random: () => 0,
  });

  await assert.rejects(worker.runOnce(), /database unavailable/);
  assert.equal(handled, 1);
  assert.deepEqual(calls, ["claim", "fail"]);
});


test("outbox worker validates injected clock and error observer configuration", () => {
  const { port } = portFor([]);
  assert.throws(() => new NotificationOutboxWorker(port, {
    handler: async () => {}, now: 42 as unknown as () => Date,
  }), /configuration/);
  assert.throws(() => new NotificationOutboxWorker(port, {
    handler: async () => {}, onError: true as unknown as (error: unknown) => void,
  }), /configuration/);
});

test("outbox worker rejects an invalid clock value before claiming events", async () => {
  const { port, calls } = portFor([event()]);
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => {}, now: () => new Date(Number.NaN),
  });
  await assert.rejects(worker.runOnce(), /clock must return a valid Date/);
  assert.deepEqual(calls, []);
});


test("outbox worker clones clock dates before passing them to persistence", async () => {
  const clockValue = new Date(1000);
  let claimedAt: Date | undefined;
  let completedAt: Date | undefined;
  const port = {
    async claimNotificationOutbox(input: { now: Date }) {
      claimedAt = input.now;
      input.now.setTime(99_000);
      return [event()];
    },
    async completeNotificationOutbox(input: { now: Date }) {
      completedAt = input.now;
      return true;
    },
    async failNotificationOutbox() { return true; },
  } as unknown as NotificationPort;
  const worker = new NotificationOutboxWorker(port, {
    handler: async () => {},
    now: () => clockValue,
  });

  await worker.runOnce();
  assert.ok(claimedAt instanceof Date);
  assert.ok(completedAt instanceof Date);
  assert.notEqual(claimedAt, clockValue);
  assert.notEqual(completedAt, clockValue);
  assert.equal(clockValue.getTime(), 1000);
  assert.equal(completedAt.getTime(), 1000);
});
