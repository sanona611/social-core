import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { SocialCore, type DatabaseAdapter, type QueryResult, type SqlQuery, type TenantTransaction } from "@social-core/core-foundation";
import { createNotificationsModule, NotificationError, type NotificationsServices } from "../src/index.js";

function database(): DatabaseAdapter {
  return {
    async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
      const tx: TenantTransaction = { appId, async query<Row>(query: SqlQuery): Promise<QueryResult<Row>> {
        if (query.text.includes("INSERT INTO public.social_notifications")) {
          const v = query.values ?? []; const now = new Date();
          return { rows: [{ notification_id: v[1], recipient_user_id: v[2], actor_user_id: v[3], type: v[4], payload: JSON.parse(String(v[5])), created_at: now, read_at: null } as Row], rowCount: 1 };
        }
        if (query.text.includes("UPDATE public.social_notifications")) return { rows: [], rowCount: 1 };
        if (query.text.includes("DELETE FROM public.social_notifications")) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }};
      return work(tx);
    }, async close() {},
  };
}
test("creates app-scoped notification using an issued actor", async () => {
  const core = await SocialCore.create({ app: { id: "notify-app" }, modules: [createNotificationsModule({ database: database() })] });
  const actor = core.issueActor({ userId: "alice" });
  const service = core.getModule<NotificationsServices>("notifications");
  const item = await service.create(actor, { recipientUserId: "bob", type: "friend.request", payload: { requestId: "r1" } });
  equal(item.actorUserId, "alice"); equal(item.recipientUserId, "bob"); equal(item.type, "friend.request");
  await core.close();
});
test("rejects invalid notification input", async () => {
  const core = await SocialCore.create({ app: { id: "notify-validation" }, modules: [createNotificationsModule({ database: database() })] });
  const service = core.getModule<NotificationsServices>("notifications");
  const actor = core.issueActor({ userId: "alice" });
  await rejects(service.create(actor, { recipientUserId: "bob", type: "Invalid Type" }), (e: unknown) => e instanceof NotificationError && e.code === "INVALID_INPUT");
  await core.close();
});
