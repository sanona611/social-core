import { test } from "node:test";
import { equal, rejects, match } from "node:assert/strict";
import { createActivityFeedModule, ActivityFeedError, createActivityCursor } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "alice" });
const other: ActorContext = Object.freeze({ appId: "app-two", userId: "alice" });
const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
let inserted: Record<string, unknown> | null = null;
const database: DatabaseAdapter = {
  async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    const tx: TenantTransaction = {
      appId,
      async query<R>(query: { text: string; values?: readonly unknown[] }) {
        calls.push(query);
        if (query.text.includes("SELECT event_id") && query.text.includes("idempotency_key")) {
          return { rows: inserted ? [inserted as R] : [], rowCount: inserted ? 1 : 0 };
        }
        if (query.text.includes("INSERT INTO public.social_activity_events")) {
          const values = query.values ?? [];
          inserted = {
            event_id: values[1], actor_user_id: values[2], event_type: values[3],
            payload: JSON.parse(String(values[4])), visibility: values[5],
            created_at: new Date("2026-01-01T00:00:00.000Z"),
          };
          return { rows: [inserted as R], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    return work(tx);
  },
  async close() {},
};
const module = createActivityFeedModule({ database });
const services = await module.register({
  app: Object.freeze({ id: "app-one" }), appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("publishes an app-scoped event and returns the idempotent event on retry", async () => {
  const input = { type: "game.level.completed", payload: { level: 4 }, idempotencyKey: "level-4" };
  const first = await services.publish(actor, input);
  const second = await services.publish(actor, input);
  equal(first.id, second.id);
  equal(first.visibility, "friends");
  equal(first.actorUserId, "alice");
});
test("rejects reuse of an idempotency key with different content", async () => {
  await rejects(services.publish(actor, {
    type: "game.level.failed", payload: { level: 4 }, idempotencyKey: "level-4",
  }), (error: unknown) => error instanceof ActivityFeedError && error.code === "IDEMPOTENCY_CONFLICT");
});
test("rejects untrusted and cross-app actors and malformed input", async () => {
  await rejects(services.list({ appId: "app-one", userId: "alice" }), /untrusted actor/);
  await rejects(services.list(other), /untrusted actor/);
  await rejects(services.publish(actor, { type: "Bad Type", idempotencyKey: "x" }),
    (error: unknown) => error instanceof ActivityFeedError && error.code === "INVALID_INPUT");
  await rejects(services.list(actor, { limit: 101 }),
    (error: unknown) => error instanceof ActivityFeedError && error.code === "INVALID_INPUT");
});
test("feed query enforces accepted friendship, both-direction block exclusion and private visibility", async () => {
  await services.list(actor, { limit: 10 });
  const query = calls.at(-1)!;
  match(query.text, /social_friendships/);
  match(query.text, /social_user_blocks/);
  match(query.text, /e\.visibility='friends'/);
  equal(query.values?.[0], "app-one");
  equal(query.values?.[1], "alice");
});
test("cursor pagination uses timestamp and event ID and rejects invalid cursors", async () => {
  const cursor = createActivityCursor({
    id: "event-1", actorUserId: "bob", type: "game.score",
    payload: {}, visibility: "friends", createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  await services.list(actor, { before: cursor });
  const query = calls.at(-1)!;
  match(query.text, /created_at,e\.event_id/);
  equal(query.values?.[2], "2026-01-01T00:00:00.000Z");
  equal(query.values?.[3], "event-1");
  await rejects(services.list(actor, { before: "not-a-cursor" }),
    (error: unknown) => error instanceof ActivityFeedError && error.code === "INVALID_INPUT");
});
