import test from "node:test";
import assert from "node:assert/strict";
import { NotificationsService, InvalidNotificationInputError } from "../src/notifications/index.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { NotificationPort } from "../src/notifications/index.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";

const appId = "notifications-app" as AppId;
const userId = "user-a" as AppUserId;
const now = new Date("2026-01-01T00:00:00.000Z");

function fixture() {
  const calls: string[] = [];
  const port: NotificationPort = {
    async listNotifications() { calls.push("list"); return { notifications: [], nextCursor: null }; },
    async unreadNotificationCount() { calls.push("count"); return 3; },
    async markNotificationRead() { calls.push("mark"); return true; },
    async setNotificationPreference(input) {
      calls.push("preference");
      return { appId: input.appId, appUserId: input.userId, notificationType: input.notificationType, enabled: input.enabled, updatedAt: input.now };
    },
    async listNotificationPreferences() { calls.push("preferences"); return []; },
    async markConversationRead() { calls.push("read-conversation"); return "42"; },
    async getConversationReadState() { calls.push("read-state"); return []; },
    async claimNotificationOutbox() { calls.push("claim"); return []; },
    async completeNotificationOutbox() { calls.push("complete"); return true; },
    async failNotificationOutbox() { calls.push("fail"); return true; },
  };
  return { service: new NotificationsService(port, { now: () => now, capabilities: allowAllCapabilities }), calls };
}

test("notifications service delegates inbox, unread count, preferences, and read receipts", async () => {
  const { service, calls } = fixture();
  assert.equal((await service.list({ appId, userId })).notifications.length, 0);
  assert.equal(await service.unreadCount({ appId, userId }), 3);
  assert.equal(await service.markRead({ appId, userId, notificationId: "n1" }), true);
  assert.equal((await service.setPreference({ appId, userId, notificationType: "message.received", enabled: false })).enabled, false);
  assert.equal(await service.markConversationRead({ appId, conversationId: "c1", userId }), "42");
  assert.deepEqual(calls, ["list", "count", "mark", "preference", "read-conversation"]);
});

test("notifications service rejects malformed, oversized, and out-of-range cursors", async () => {
  const { service } = fixture();
  await assert.rejects(service.list({ appId, userId, before: "invalid" }), InvalidNotificationInputError);
  await assert.rejects(service.list({ appId, userId, before: "9".repeat(10000) }), InvalidNotificationInputError);
  await assert.rejects(service.list({ appId, userId, before: "9223372036854775808" }), InvalidNotificationInputError);
  await assert.rejects(service.list({ appId, userId, before: "0" }), InvalidNotificationInputError);
  await assert.rejects(service.setPreference({ appId, userId, notificationType: "BAD TYPE", enabled: true }), InvalidNotificationInputError);
});

test("notifications service rejects invalid maximum page sizes", () => {
  const { service } = fixture();
  assert.ok(service);
  assert.throws(() => new NotificationsService({} as NotificationPort, { maxPageSize: 0, capabilities: allowAllCapabilities }), /maxPageSize/);
  assert.throws(() => new NotificationsService({} as NotificationPort, { maxPageSize: Number.MAX_SAFE_INTEGER + 1, capabilities: allowAllCapabilities }), /maxPageSize/);
});
