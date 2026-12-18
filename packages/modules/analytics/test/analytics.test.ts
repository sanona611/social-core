import { test } from "node:test";
import { equal, match, rejects } from "node:assert/strict";
import { createAnalyticsModule, AnalyticsError } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "operator" });
const other: ActorContext = Object.freeze({ appId: "app-two", userId: "operator" });
const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
let allowed = true;
const database: DatabaseAdapter = {
  async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    const tx: TenantTransaction = { appId, async query<R>(query: { text: string; values?: readonly unknown[] }) {
      calls.push(query);
      if (query.text.includes("generate_series")) return { rows: [{ day: "2026-12-01", active_users: "3", messages: "7", activity_events: "5" }] as unknown as R[], rowCount: 1 };
      return { rows: [{ users: "20", active_users: "8", friendships: "12", messages: "40", notifications: "30", activity_events: "25" }] as R[], rowCount: 1 };
    }};
    return work(tx);
  },
  async close() {},
};
const module = createAnalyticsModule({ database, async authorize() { return allowed; } });
const services = await module.register({
  app: Object.freeze({ id: "app-one" }), appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("overview returns aggregate counts without exposing user-level records", async () => {
  const result = await services.overview(actor, { since: new Date("2026-12-01T00:00:00Z") });
  equal(result.users, 20); equal(result.activeUsers, 8); equal(result.messages, 40);
  match(calls.at(-1)!.text, /count\(DISTINCT actor_user_id\)/);
  match(calls.at(-1)!.text, /social_friendships/);
});
test("daily activity returns a bounded date series", async () => {
  const result = await services.dailyActivity(actor, { days: 7 });
  equal(result[0]?.activeUsers, 3); equal(result[0]?.messages, 7);
  match(calls.at(-1)!.text, /generate_series/);
  equal(calls.at(-1)!.values?.[1], 7);
});
test("authorization, app isolation and input validation are enforced", async () => {
  await rejects(services.overview(other), /untrusted actor/);
  allowed = false;
  await rejects(services.overview(actor), (e: unknown) => e instanceof AnalyticsError && e.code === "FORBIDDEN");
  allowed = true;
  await rejects(services.dailyActivity(actor, { days: 91 }), (e: unknown) => e instanceof AnalyticsError && e.code === "INVALID_INPUT");
  await rejects(services.overview(actor, { since: new Date("invalid") }), (e: unknown) => e instanceof AnalyticsError);
});
