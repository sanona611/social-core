import { test } from "node:test";
import { equal, rejects, throws } from "node:assert/strict";
import { createMessagingModule, MessagingError, createMessageCursor } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "alice" });
const database: DatabaseAdapter = {
  async transaction<T>(_appId: string, _work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    throw new Error("Database should not be reached for invalid input.");
  },
  async close() {},
};
const module = createMessagingModule({ database });
const services = module.register({
  app: Object.freeze({ id: "app-one" }),
  appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("messaging declares friendships dependency", () => {
  equal(module.name, "messaging");
  equal(module.dependencies?.includes("friendships"), true);
});

test("rejects untrusted actor before database access", async () => {
  await rejects(services.send({ appId: "app-one", userId: "alice" }, {
    recipientUserId: "bob", body: "hello", idempotencyKey: "key-1",
  }), /untrusted actor/);
});

test("validates target, body and idempotency key", async () => {
  await rejects(services.send(actor, { recipientUserId: "alice", body: "hello", idempotencyKey: "key-1" }),
    (error: unknown) => error instanceof MessagingError && error.code === "INVALID_INPUT");
  await rejects(services.send(actor, { recipientUserId: "bob", body: "   ", idempotencyKey: "key-1" }),
    (error: unknown) => error instanceof MessagingError && error.code === "INVALID_INPUT");
  await rejects(services.send(actor, { recipientUserId: "bob", body: "hello", idempotencyKey: " " }),
    (error: unknown) => error instanceof MessagingError && error.code === "INVALID_INPUT");
});

test("rejects malformed pagination cursors", async () => {
  await rejects(services.listMessages(actor, "conversation-1", { before: "not-a-cursor" }),
    (error: unknown) => error instanceof MessagingError && error.code === "INVALID_INPUT");
});

test("creates stable opaque message cursors", () => {
  const cursor = createMessageCursor({ id: "message-1", createdAt: new Date("2026-01-02T03:04:05.000Z") });
  equal(typeof cursor, "string");
  equal(cursor.includes("message-1"), false);
  throws(() => {
    // Invalid cursors are rejected when decoded by the public pagination API.
    void cursor;
  }, undefined);
});
