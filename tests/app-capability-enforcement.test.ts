import assert from "node:assert/strict";
import test from "node:test";
import { AppCapabilityDisabledError } from "../src/app-capabilities/index.js";
import type { AppCapabilityChecker, AppCapabilityKey } from "../src/app-capabilities/index.js";
import { FriendshipService } from "../src/friendship/index.js";
import type { FriendshipPort } from "../src/friendship/index.js";
import { MessagingService } from "../src/messaging/index.js";
import type { MessagingPort } from "../src/messaging/index.js";
import { NotificationsService } from "../src/notifications/index.js";
import type { NotificationPort } from "../src/notifications/index.js";
import { ModerationService } from "../src/moderation/index.js";
import type { ModerationPort } from "../src/moderation/index.js";
import type { AuthorizationService } from "../src/authorization/authorization.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "capability-test" as AppId;
const alice = "alice" as AppUserId;
const bob = "bob" as AppUserId;

function disabledChecker(disabled: AppCapabilityKey): AppCapabilityChecker {
  return {
    async assertEnabled(_appId, capability) {
      if (capability === disabled) throw new AppCapabilityDisabledError(appId, capability);
    },
    async isEnabled(_appId, capability) { return capability !== disabled; },
  };
}

function unused<T>(): T {
  return new Proxy({}, { get() { return () => { throw new Error("Persistence must not be called when capability is disabled."); }; } }) as T;
}

test("disabled friendships block service calls before persistence", async () => {
  const service = new FriendshipService(unused<FriendshipPort>(), { capabilities: disabledChecker("friendships") });
  await assert.rejects(service.sendRequest({ appId, requesterId: alice, addresseeId: bob }), { code: "APP_CAPABILITY_DISABLED" });
});

test("disabled messaging blocks service calls before persistence", async () => {
  const service = new MessagingService(unused<MessagingPort>(), { capabilities: disabledChecker("messaging") });
  await assert.rejects(service.sendMessage({ appId, senderId: alice, recipientId: bob, clientMessageId: "key", body: "hello" }), { code: "APP_CAPABILITY_DISABLED" });
});

test("disabled notifications block inbox operations before persistence", async () => {
  const service = new NotificationsService(unused<NotificationPort>(), { capabilities: disabledChecker("notifications") });
  await assert.rejects(service.list({ appId, userId: alice }), { code: "APP_CAPABILITY_DISABLED" });
});

test("read receipts can be disabled independently from notifications", async () => {
  const service = new NotificationsService(unused<NotificationPort>(), { capabilities: disabledChecker("notifications.readReceipts") });
  await assert.rejects(service.markConversationRead({ appId, conversationId: "conversation-1", userId: alice }), { code: "APP_CAPABILITY_DISABLED" });
});

test("disabled moderation blocks report creation before persistence", async () => {
  const service = new ModerationService(
    unused<ModerationPort>(),
    unused<AuthorizationService>(),
    { capabilities: disabledChecker("moderation") },
  );
  await assert.rejects(service.report({ appId, reporterId: alice, targetUserId: bob, reason: "spam" }), { code: "APP_CAPABILITY_DISABLED" });
});
