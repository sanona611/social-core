import { test } from "node:test";
import { equal, match, rejects } from "node:assert/strict";
import { createSearchDiscoveryModule, SearchDiscoveryError, createSearchCursor } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "alice" });
const other: ActorContext = Object.freeze({ appId: "app-two", userId: "alice" });
const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
const database: DatabaseAdapter = {
  async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    const tx: TenantTransaction = { appId, async query<R>(query: { text: string; values?: readonly unknown[] }) {
      calls.push(query);
      return { rows: [], rowCount: query.text.startsWith("UPDATE public.social_profiles") ? 1 : 0 };
    }};
    return work(tx);
  },
  async close() {},
};
const module = createSearchDiscoveryModule({ database });
const services = await module.register({
  app: Object.freeze({ id: "app-one" }), appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("search is app-scoped, discoverability-aware and excludes blocks", async () => {
  await services.search(actor, { query: "ali", relationship: "friends" });
  const query = calls.at(-1)!;
  match(query.text, /p\.discoverable=true/);
  match(query.text, /social_user_blocks/);
  match(query.text, /social_friendships/);
  equal(query.values?.[0], "app-one");
  equal(query.values?.[1], "alice");
  equal(query.values?.[3], "friends");
});
test("rejects malformed, short and cross-app search requests", async () => {
  await rejects(services.search(actor, { query: "a" }), (e: unknown) => e instanceof SearchDiscoveryError && e.code === "INVALID_INPUT");
  await rejects(services.search(other, { query: "alice" }), /untrusted actor/);
  await rejects(services.search(actor, { query: "alice", limit: 51 }), (e: unknown) => e instanceof SearchDiscoveryError);
});
test("discoverability updates only the actor profile", async () => {
  await services.setDiscoverable(actor, false);
  const query = calls.at(-1)!;
  match(query.text, /UPDATE public\.social_profiles SET discoverable/);
  equal(query.values?.[1], "alice");
  equal(query.values?.[2], false);
});
test("cursor encodes stable display-name and user-ID ordering", () => {
  const cursor = createSearchCursor({ displayName: "Alice", userId: "user-2" });
  equal(Buffer.from(cursor, "base64url").toString("utf8"), JSON.stringify({ n: "Alice", id: "user-2" }));
});
