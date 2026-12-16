import test from "node:test";
import assert from "node:assert/strict";
import { SocialCoreClient, type ProtectedExecutor } from "../src/runtime/facades.js";
import type { SocialCoreRequestContext } from "../src/runtime/request-context.js";
import type { MessagingService } from "../src/messaging/messaging.service.js";
import type { FriendshipService } from "../src/friendship/friendship.service.js";
import type { NotificationsService } from "../src/notifications/notifications.service.js";
import type { SessionManagerService } from "../src/authentication/session-manager.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const trustedContext: SocialCoreRequestContext = Object.freeze({
  principal: Object.freeze({
    appId: "trusted-app" as AppId,
    appUserId: "trusted-user" as AppUserId,
    sessionId: "trusted-session",
  }),
  authenticatedAt: "2026-12-16T00:00:00.000Z",
  accessExpiresAt: "2026-12-16T01:00:00.000Z",
});

test("tenant facade derives tenant and actor IDs only from verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  let sent: unknown;
  const messaging = {
    sendMessage: async (input: unknown) => { sent = input; return { messageId: "m1" }; },
  } as unknown as MessagingService;
  const friendships = {} as FriendshipService;
  const notifications = {} as NotificationsService;
  const client = new SocialCoreClient(execute, messaging, friendships, notifications, {} as SessionManagerService);

  await client.messaging.sendMessage({
    appId: "route-app" as AppId,
    authorizationHeader: "Bearer token",
    senderId: "forged-sender" as AppUserId,
    appUserId: "forged-user" as AppUserId,
    recipientId: "recipient" as AppUserId,
    clientMessageId: "client-message-1",
    body: "hello",
  } as never);

  assert.deepEqual(sent, {
    appId: trustedContext.principal.appId,
    senderId: trustedContext.principal.appUserId,
    recipientId: "recipient",
    clientMessageId: "client-message-1",
    body: "hello",
  });
  assert.equal(calls[0]?.permission, "messaging.send");
});

test("tenant facade does not pass caller-supplied actor fields to domain services", async () => {
  const execute: ProtectedExecutor = async (_input, operation) => ({
    status: "success",
    context: trustedContext,
    value: await operation(trustedContext),
  });
  let request: unknown;
  const friendships = {
    sendRequest: async (input: unknown) => { request = input; return { requestId: "r1" }; },
  } as unknown as FriendshipService;
  const client = new SocialCoreClient(
    execute,
    {} as MessagingService,
    friendships,
    {} as NotificationsService,
    {} as SessionManagerService,
  );

  await client.friendships.sendRequest({
    appId: "untrusted-route" as AppId,
    authorizationHeader: "Bearer token",
    requesterId: "forged-requester" as AppUserId,
    actorId: "forged-actor" as AppUserId,
    addresseeId: "target-user" as AppUserId,
  } as never);

  assert.deepEqual(request, {
    appId: trustedContext.principal.appId,
    requesterId: trustedContext.principal.appUserId,
    addresseeId: "target-user",
  });
});


test("session facade derives account and current session from verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  let revoked: unknown;
  let revokedOthers: unknown;
  const sessions = {
    listSessions: async (input: unknown) => { calls.push({ permission: "domain.list", args: input }); return []; },
    revokeSession: async (input: unknown) => { revoked = input; },
    revokeOtherSessions: async (input: unknown) => { revokedOthers = input; return 2; },
  } as unknown as SessionManagerService;
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService, sessions);

  await client.sessions.list({ appId: "route-app" as AppId, authorizationHeader: "Bearer token" });
  const listed = calls.find(call => call.permission === "domain.list")?.args as Record<string, unknown>;
  assert.deepEqual(listed, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currentSessionId: trustedContext.principal.sessionId });

  await client.sessions.revoke({ authorizationHeader: "Bearer token", sessionId: "owned-session", appId: "forged-app" as AppId } as never);
  assert.deepEqual(revoked, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, sessionId: "owned-session" });
  assert.equal(calls.find(call => call.permission === "sessions.revoke")?.permission, "sessions.revoke");

  await client.sessions.revokeOthers({ appId: "route-app" as AppId, authorizationHeader: "Bearer token" });
  assert.deepEqual(revokedOthers, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currentSessionId: trustedContext.principal.sessionId });
});
