import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { SocialCore, type DatabaseAdapter, type QueryResult, type SqlQuery, type TenantTransaction } from "@social-core/core-foundation";
import { createNotificationsModule, NotificationError, type NotificationsServices, type Notification } from "../src/index.js";

interface StoredNotification {
  notification_id: string; recipient_user_id: string; actor_user_id: string | null;
  type: string; payload: Record<string, unknown>; created_at: Date; read_at: Date | null;
}
function database(): DatabaseAdapter {
  const rows: StoredNotification[] = [];
  let sequence = 0;
  return {
    async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
      const tx: TenantTransaction = { appId, async query<Row>(query: SqlQuery): Promise<QueryResult<Row>> {
        const v = query.values ?? [];
        if (query.text.includes("INSERT INTO public.social_notifications")) {
          const row: StoredNotification = { notification_id: String(v[1]), recipient_user_id: String(v[2]), actor_user_id: String(v[3]), type: String(v[4]), payload: JSON.parse(String(v[5])), created_at: new Date(Date.now() + sequence++), read_at: null };
          rows.push(row);
          return { rows: [row as Row], rowCount: 1 };
        }
        if (query.text.includes("SELECT") && query.text.includes("FROM public.social_notifications")) {
          const before = v[3] == null ? null : new Date(String(v[3]));
          const found = rows.filter(r => r.recipient_user_id === v[1] && (v[2] !== true || r.read_at === null) && (!before || r.created_at < before))
            .sort((a,b) => b.created_at.getTime() - a.created_at.getTime() || b.notification_id.localeCompare(a.notification_id))
            .slice(0, Number(v[4]));
          return { rows: found as Row[], rowCount: found.length };
        }
        if (query.text.includes("UPDATE public.social_notifications") && query.text.includes("notification_id=$2")) {
          const row = rows.find(r => r.notification_id === v[1] && r.recipient_user_id === v[2]);
          if (row && row.read_at === null) row.read_at = new Date();
          return { rows: [], rowCount: row ? 1 : 0 };
        }
        if (query.text.includes("UPDATE public.social_notifications") && query.text.includes("read_at IS NULL")) {
          const found = rows.filter(r => r.recipient_user_id === v[1] && r.read_at === null);
          found.forEach(r => { r.read_at = new Date(); });
          return { rows: [], rowCount: found.length };
        }
        if (query.text.includes("DELETE FROM public.social_notifications")) {
          const index = rows.findIndex(r => r.notification_id === v[1] && r.recipient_user_id === v[2]);
          if (index >= 0) rows.splice(index, 1);
          return { rows: [], rowCount: index >= 0 ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      }};
      return work(tx);
    }, async close() {},
  };
}
async function setup(appId: string) {
  const core = await SocialCore.create({ app: { id: appId }, modules: [createNotificationsModule({ database: database() })] });
  return { core, service: core.getModule<NotificationsServices>("notifications"), actor: (userId: string) => core.issueActor({ userId }) };
}

test("creates app-scoped notification using an issued actor", async () => {
  const { core, service, actor } = await setup("notify-app");
  const item = await service.create(actor("alice"), { recipientUserId: "bob", type: "friend.request", payload: { requestId: "r1" } });
  equal(item.actorUserId, "alice"); equal(item.recipientUserId, "bob"); equal(item.type, "friend.request");
  await core.close();
});
test("rejects invalid notification input", async () => {
  const { core, service, actor } = await setup("notify-validation");
  await rejects(service.create(actor("alice"), { recipientUserId: "bob", type: "Invalid Type" }), (e: unknown) => e instanceof NotificationError && e.code === "INVALID_INPUT");
  await core.close();
});
test("lists only notifications owned by the recipient", async () => {
  const { core, service, actor } = await setup("notify-owner");
  await service.create(actor("alice"), { recipientUserId: "alice", type: "system.alert" });
  await service.create(actor("alice"), { recipientUserId: "bob", type: "system.alert" });
  const own = await service.list(actor("alice"));
  equal(own.length, 1); equal(own[0]!.recipientUserId, "alice");
  await core.close();
});
test("prevents another user from reading or deleting a notification", async () => {
  const { core, service, actor } = await setup("notify-mutations");
  const item = await service.create(actor("alice"), { recipientUserId: "alice", type: "system.alert" });
  await rejects(service.markRead(actor("mallory"), item.id), (e: unknown) => e instanceof NotificationError && e.code === "NOT_FOUND");
  await rejects(service.delete(actor("mallory"), item.id), (e: unknown) => e instanceof NotificationError && e.code === "NOT_FOUND");
  equal((await service.list(actor("alice"))).length, 1);
  await core.close();
});
test("supports timestamp pagination and unread filtering", async () => {
  const { core, service, actor } = await setup("notify-pagination");
  const recipient = actor("alice");
  const first = await service.create(recipient, { recipientUserId: "alice", type: "system.one" });
  await service.create(recipient, { recipientUserId: "alice", type: "system.two" });
  const third = await service.create(recipient, { recipientUserId: "alice", type: "system.three" });
  const page = await service.list(recipient, { limit: 2 });
  equal(page.length, 2); equal(page[0]!.id, third.id);
  const next = await service.list(recipient, { before: page[1]!.createdAt.toISOString(), limit: 2 });
  equal(next.length, 1); equal(next[0]!.id, first.id);
  await service.markRead(recipient, third.id);
  const unread = await service.list(recipient, { unreadOnly: true });
  equal(unread.length, 2); equal(unread.some((n: Notification) => n.id === third.id), false);
  await core.close();
});
test("marks all recipient notifications as read and rejects invalid cursors", async () => {
  const { core, service, actor } = await setup("notify-mark-all");
  const recipient = actor("alice");
  await service.create(recipient, { recipientUserId: "alice", type: "system.one" });
  await service.create(recipient, { recipientUserId: "alice", type: "system.two" });
  equal(await service.markAllRead(recipient), 2);
  equal((await service.list(recipient, { unreadOnly: true })).length, 0);
  await rejects(service.list(recipient, { before: "not-a-date" }), (e: unknown) => e instanceof NotificationError && e.code === "INVALID_INPUT");
  await core.close();
});
