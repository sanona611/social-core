import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { createPresenceModule, InMemoryPresenceStore, PresenceError } from "../src/index.js";
import type { ActorContext } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "alice" });
const other: ActorContext = Object.freeze({ appId: "app-two", userId: "alice" });
let clock = new Date("2026-01-01T00:00:00.000Z");
const store = new InMemoryPresenceStore();
const module = createPresenceModule({ store, heartbeatTtlMs: 5_000, now: () => new Date(clock) });
const services = await module.register({
  app: Object.freeze({ id: "app-one" }), appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("declares presence module and marks a user online on heartbeat", async () => {
  equal(module.name, "presence");
  const presence = await services.heartbeat(actor);
  equal(presence.status, "online");
  equal(presence.expiresAt?.getTime(), clock.getTime() + 5_000);
});
test("automatically expires online status and retains lastSeen", async () => {
  clock = new Date(clock.getTime() + 5_001);
  const presence = await services.get(actor, "alice");
  equal(presence?.status, "offline");
  equal(presence?.lastSeenAt.getTime(), clock.getTime() - 5_001);
});
test("supports explicit offline and visibility privacy", async () => {
  await services.heartbeat(actor);
  await services.setVisibility(actor, false);
  equal(await services.get(actor, "alice"), null);
  await services.setVisibility(actor, true);
  await services.goOffline(actor);
  equal((await services.get(actor, "alice"))?.status, "offline");
});
test("rejects untrusted actors, cross-app actors and invalid batches", async () => {
  await rejects(services.heartbeat({ appId: "app-one", userId: "alice" }), /untrusted actor/);
  await rejects(services.heartbeat(other), (error: unknown) => error instanceof PresenceError);
  await rejects(services.getMany(actor, Array.from({ length: 201 }, (_, i) => String(i))),
    (error: unknown) => error instanceof PresenceError && error.code === "INVALID_INPUT");
});
test("isolates app namespaces in the store", async () => {
  await store.heartbeat("app-two", "alice", clock, new Date(clock.getTime() + 10_000));
  equal((await store.get("app-one", "alice", clock))?.status, "offline");
  equal((await store.get("app-two", "alice", clock))?.status, "online");
});
