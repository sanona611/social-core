import { test } from "node:test";
import { equal, match, rejects } from "node:assert/strict";
import { createModerationModule, ModerationError } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor: ActorContext = Object.freeze({ appId: "app-one", userId: "alice" });
const other: ActorContext = Object.freeze({ appId: "app-two", userId: "alice" });
const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
let allowed = true;
const database: DatabaseAdapter = {
  async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
    const tx: TenantTransaction = {
      appId,
      async query<R>(query: { text: string; values?: readonly unknown[] }) {
        calls.push(query);
        if (query.text.includes("INSERT INTO public.social_moderation_reports")) return { rows: [{
          report_id: "r1", reporter_id: "alice", target_user_id: "bob", message_id: null, reason: "spam",
          description: "", status: "open", reviewer_id: null, resolution_code: null,
          created_at: new Date(), updated_at: new Date(),
        }] as R[], rowCount: 1 };
        if (query.text.includes("INSERT INTO public.social_moderation_actions")) return { rows: [{
          action_id: "a1", actor_id: "mod", target_user_id: "alice", message_id: null, action_type: "warn",
          reason_code: "spam", note: "", created_at: new Date(), expires_at: null, revoked_at: null,
        }] as R[], rowCount: 1 };
        if (query.text.includes("INSERT INTO public.social_moderation_appeals")) return { rows: [{
          appeal_id: "ap1", action_id: "a1", appellant_id: "alice", statement: "This action is incorrect.",
          status: "pending", reviewer_id: null, decision_note: null, created_at: new Date(), decided_at: null,
        }] as R[], rowCount: 1 };
        if (query.text.includes("SELECT m.message_id")) return { rows: [{
          message_id: "m1", sender_id: "bob", body: "hello", created_at: new Date(), conversation_id: "c1",
        }] as R[], rowCount: 1 };
        if (query.text.includes("SELECT message_id,sender_id,body,created_at")) return { rows: [] as R[], rowCount: 0 };
        if (query.text.includes("SELECT * FROM public.social_moderation_evidence")) return { rows: [] as R[], rowCount: 0 };
        if (query.text.includes("UPDATE public.social_moderation_reports")) return { rows: [{
          report_id: "r1", reporter_id: "alice", target_user_id: "bob", message_id: null, reason: "spam",
          description: "", status: "resolved", reviewer_id: "mod", resolution_code: "action_taken",
          created_at: new Date(), updated_at: new Date(),
        }] as R[], rowCount: 1 };
        return { rows: [] as R[], rowCount: query.text.startsWith("UPDATE") ? 1 : 0 };
      },
    };
    return work(tx);
  },
  async close() {},
};
const module = createModerationModule({
  database,
  authorizeReviewer: async (_principal, _permission) => allowed,
});
const services = await module.register({
  app: Object.freeze({ id: "app-one" }), appId: "app-one",
  logger: { info() {}, warn() {}, error() {} },
  assertActor(value) { if (value !== actor) throw new Error("untrusted actor"); },
});

test("reports are app-scoped and reject self-reporting or invalid reasons", async () => {
  const report = await services.reportUser(actor, "bob", "spam");
  equal(report.id, "r1");
  equal(calls.at(-1)?.values?.[0], "app-one");
  await rejects(services.reportUser(actor, "alice", "spam"), ModerationError);
  await rejects(services.reportUser(actor, "bob", "invalid" as never), ModerationError);
  await rejects(services.reportUser(other, "bob", "spam"), /untrusted actor/);
});

test("message reports snapshot evidence in the same tenant transaction", async () => {
  const report = await services.reportMessage(actor, "m1", "harassment");
  equal(report.messageId, null);
  match(calls.find(x => x.text.includes("INSERT INTO public.social_moderation_evidence"))!.text, /context_snapshot/);
  equal(calls.find(x => x.text.includes("INSERT INTO public.social_moderation_evidence"))!.values?.[0], "app-one");
});

test("review queues and evidence require explicit reviewer authorization", async () => {
  allowed = false;
  await rejects(services.queue(actor), (e: unknown) => e instanceof ModerationError && e.code === "FORBIDDEN");
  await rejects(services.evidence(actor, "r1"), (e: unknown) => e instanceof ModerationError && e.code === "FORBIDDEN");
  allowed = true;
  equal((await services.queue(actor)).length, 0);
});

test("report review validates resolution and persists reviewer identity", async () => {
  const report = await services.review(actor, "r1", "resolved", "action_taken");
  equal(report.status, "resolved");
  equal(report.reviewerId, "mod");
  await rejects(services.review(actor, "r1", "dismissed"), ModerationError);
});

test("moderation actions and appeals preserve actor-scoped workflow", async () => {
  const action = await services.executeAction(actor, { targetUserId: "alice", type: "warn", reasonCode: "spam" });
  equal(action.id, "a1");
  const appeal = await services.appeal(actor, "a1", "This action is incorrect.");
  equal(appeal.status, "pending");
  equal(await services.withdrawAppeal(actor, "ap1"), true);
  equal(calls.at(-1)?.values?.[2], "alice");
  await rejects(services.appeal(actor, "a1", "short"), ModerationError);
  allowed = false;
  await rejects(services.appealQueue(actor), (e: unknown) => e instanceof ModerationError && e.code === "FORBIDDEN");
  allowed = true;
});
