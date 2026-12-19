import test from "node:test";
import assert from "node:assert/strict";
import { SocialCoreClient, type ProtectedExecutor } from "../src/runtime/facades.js";
import type { SocialCoreRequestContext } from "../src/runtime/request-context.js";
import type { MessagingService } from "../src/messaging/messaging.service.js";
import type { FriendshipService } from "../src/friendship/friendship.service.js";
import type { NotificationsService } from "../src/notifications/notifications.service.js";
import type { SessionManagerService } from "../src/authentication/session-manager.service.js";
import type { ProfileService } from "../src/profile/profile.service.js";
import type { PresenceService } from "../src/presence/presence.service.js";
import type { ModerationService } from "../src/moderation/moderation.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { GameDataCollectionService } from "../src/game-data/game-data-collection.service.js";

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
  const client = new SocialCoreClient(execute, messaging, friendships, notifications, {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService);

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
    {} as ProfileService,
    {} as PresenceService,
    {} as ModerationService,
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
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService, sessions, {} as ProfileService, {} as PresenceService, {} as ModerationService);

  await client.sessions.list({ appId: "route-app" as AppId, authorizationHeader: "Bearer token" });
  const listed = calls.find(call => call.permission === "domain.list")?.args as Record<string, unknown>;
  assert.deepEqual(listed, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currentSessionId: trustedContext.principal.sessionId });

  await client.sessions.revoke({ authorizationHeader: "Bearer token", sessionId: "owned-session", appId: "forged-app" as AppId } as never);
  assert.deepEqual(revoked, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, sessionId: "owned-session" });
  assert.equal(calls.find(call => call.permission === "sessions.revoke")?.permission, "sessions.revoke");

  await client.sessions.revokeOthers({ appId: "route-app" as AppId, authorizationHeader: "Bearer token" });
  assert.deepEqual(revokedOthers, { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currentSessionId: trustedContext.principal.sessionId });
});


test("friendship facade derives actor for cancel, removal, and request listing", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const received: unknown[] = [];
  const friendships = {
    cancelRequest: async (input: unknown) => { received.push(input); return true; },
    removeFriend: async (input: unknown) => { received.push(input); return true; },
    listRequests: async (input: unknown) => { received.push(input); return []; },
  } as unknown as FriendshipService;
  const client = new SocialCoreClient(execute, {} as MessagingService, friendships, {} as NotificationsService, {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService);

  await client.friendships.cancelRequest({ appId: "untrusted" as AppId, authorizationHeader: "Bearer token", requestId: "request-1" } as never);
  await client.friendships.removeFriend({ appId: "untrusted" as AppId, authorizationHeader: "Bearer token", friendId: "friend-1" } as never);
  await client.friendships.listRequests({ appId: "untrusted" as AppId, authorizationHeader: "Bearer token", direction: "incoming" } as never);

  assert.deepEqual(received, [
    { appId: trustedContext.principal.appId, actorId: trustedContext.principal.appUserId, requestId: "request-1" },
    { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, friendId: "friend-1" },
    { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, direction: "incoming" },
  ]);
  assert.deepEqual(calls.map(call => call.permission), ["friendships.request", "friendships.manage", "friendships.read"]);
});


test("profile and presence facade derive account and session identity from the verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const received: Array<{ service: string; input: unknown }> = [];
  const profiles = {
    get: async (input: unknown) => { received.push({ service: "profile.get", input }); return null; },
    save: async (input: unknown) => { received.push({ service: "profile.save", input }); return {}; },
  } as unknown as ProfileService;
  const presence = {
    heartbeat: async (input: unknown) => { received.push({ service: "presence.heartbeat", input }); return {}; },
    disconnect: async (input: unknown) => { received.push({ service: "presence.disconnect", input }); return true; },
    setPrivacy: async (input: unknown) => { received.push({ service: "presence.setPrivacy", input }); return {}; },
    get: async (input: unknown) => { received.push({ service: "presence.get", input }); return null; },
    friends: async (input: unknown) => { received.push({ service: "presence.friends", input }); return []; },
  } as unknown as PresenceService;
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService, {} as SessionManagerService, profiles, presence, {} as ModerationService);
  const auth = { appId: "forged-app" as AppId, appUserId: "forged-user" as AppUserId, sessionId: "forged-session", authorizationHeader: "Bearer token" };
  await client.profiles.get(auth);
  await client.profiles.save({ ...auth, displayName: "Example" });
  await client.presence.heartbeat(auth);
  await client.presence.disconnect(auth);
  await client.presence.setPrivacy({ ...auth, visibility: "friends", showLastSeen: false });
  await client.presence.get({ ...auth, targetId: "target" as AppUserId });
  await client.presence.friends(auth);
  assert.deepEqual(received, [
    { service: "profile.get", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId } },
    { service: "profile.save", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, displayName: "Example" } },
    { service: "presence.heartbeat", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, sessionId: trustedContext.principal.sessionId } },
    { service: "presence.disconnect", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, sessionId: trustedContext.principal.sessionId } },
    { service: "presence.setPrivacy", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, visibility: "friends", showLastSeen: false } },
    { service: "presence.get", input: { appId: trustedContext.principal.appId, viewerId: trustedContext.principal.appUserId, targetId: "target" } },
    { service: "presence.friends", input: { appId: trustedContext.principal.appId, viewerId: trustedContext.principal.appUserId } },
  ]);
  assert.deepEqual(calls.map(call => call.permission), ["profiles.read", "profiles.manage", "presence.update", "presence.update", "presence.manage", "presence.read", "presence.read"]);
});


test("moderation client derives reporter, appellant, reviewer and actor from verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const received: Array<{ method: string; input: unknown }> = [];
  const moderation = Object.fromEntries([
    "report","myReports","appeal","myAppeals","withdrawAppeal","queue","evidence","review","act","revokeAction","actions","appealQueue","decideAppeal",
  ].map(method => [method, async (input: unknown) => { received.push({ method, input }); return method === "myReports" || method === "myAppeals" || method === "queue" || method === "actions" || method === "appealQueue" ? [] : method === "withdrawAppeal" || method === "revokeAction" ? true : {}; }])) as unknown as ModerationService;
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService, {} as SessionManagerService, {} as ProfileService, {} as PresenceService, moderation);
  const auth = { appId: "forged-app" as AppId, appUserId: "forged-user" as AppUserId, authorizationHeader: "Bearer token" };
  await client.moderation.report({ ...auth, targetUserId: "target" as AppUserId, reason: "spam" });
  await client.moderation.myReports(auth);
  await client.moderation.appeal({ ...auth, actionId: "action-1", statement: "Please review this action." });
  await client.moderation.myAppeals(auth);
  await client.moderation.withdrawAppeal({ ...auth, appealId: "appeal-1" });
  await client.moderation.queue(auth);
  await client.moderation.evidence({ ...auth, reportId: "report-1" });
  await client.moderation.review({ ...auth, reportId: "report-1", status: "reviewing" });
  await client.moderation.act({ ...auth, targetUserId: "target" as AppUserId, type: "warn", reasonCode: "policy.violation" });
  await client.moderation.revokeAction({ ...auth, actionId: "action-1", reasonCode: "review.reversed" });
  await client.moderation.actions({ ...auth, targetUserId: "target" as AppUserId });
  await client.moderation.appealQueue(auth);
  await client.moderation.decideAppeal({ ...auth, appealId: "appeal-1", decision: "upheld" });
  assert.equal(received.length, 13);
  assert.deepEqual(received[0]?.input, { appId: trustedContext.principal.appId, reporterId: trustedContext.principal.appUserId, targetUserId: "target", reason: "spam" });
  assert.deepEqual(received[2]?.input, { appId: trustedContext.principal.appId, appellantId: trustedContext.principal.appUserId, actionId: "action-1", statement: "Please review this action." });
  assert.deepEqual(received[7]?.input, { appId: trustedContext.principal.appId, reviewerId: trustedContext.principal.appUserId, reportId: "report-1", status: "reviewing" });
  assert.deepEqual(received[8]?.input, { appId: trustedContext.principal.appId, actorId: trustedContext.principal.appUserId, targetUserId: "target", type: "warn", reasonCode: "policy.violation" });
  assert.deepEqual(calls.map(call => call.permission), [
    "reports.create","reports.read.own","moderation.appeals.create","moderation.appeals.read.own","moderation.appeals.withdraw",
    "reports.review","reports.review","reports.review","moderation.actions.execute","moderation.actions.execute","moderation.actions.execute",
    "moderation.appeals.review","moderation.appeals.review",
  ]);
});


test("notification facade exposes preferences and read receipts using verified account identity", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const received: Array<{ method: string; input: unknown }> = [];
  const notifications = {
    listPreferences: async (input: unknown) => { received.push({ method: "listPreferences", input }); return []; },
    setPreference: async (input: unknown) => { received.push({ method: "setPreference", input }); return {}; },
    markConversationRead: async (input: unknown) => { received.push({ method: "markConversationRead", input }); return "42"; },
    conversationReadState: async (input: unknown) => { received.push({ method: "conversationReadState", input }); return []; },
  } as unknown as NotificationsService;
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService, notifications, {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService);
  const auth = { appId: "forged-app" as AppId, appUserId: "forged-user" as AppUserId, authorizationHeader: "Bearer token" };
  await client.notifications.listPreferences(auth);
  await client.notifications.setPreference({ ...auth, notificationType: "message.received", enabled: false });
  await client.notifications.markConversationRead({ ...auth, conversationId: "conversation-1" });
  await client.notifications.conversationReadState({ ...auth, conversationId: "conversation-1" });
  assert.deepEqual(received, [
    { method: "listPreferences", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId } },
    { method: "setPreference", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, notificationType: "message.received", enabled: false } },
    { method: "markConversationRead", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, conversationId: "conversation-1" } },
    { method: "conversationReadState", input: { appId: trustedContext.principal.appId, userId: trustedContext.principal.appUserId, conversationId: "conversation-1" } },
  ]);
  assert.deepEqual(calls.map(call => call.permission), [
    "notifications.preferences.read", "notifications.preferences.manage",
    "notifications.readReceipts.update", "notifications.readReceipts.read",
  ]);
});


test("profile username lookup uses verified app and dedicated permission", async () => {
  let received: unknown;
  let permission = "";
  const execute: ProtectedExecutor = async (input, operation) => {
    permission = input.permission;
    const value = await operation(trustedContext);
    return { status: "success", context: trustedContext, value };
  };
  const profiles = {
    getByUsername: async (input: unknown) => { received = input; return null; },
  } as unknown as ProfileService;
  const client = new SocialCoreClient(execute, {} as MessagingService, {} as FriendshipService,
    {} as NotificationsService, {} as SessionManagerService, profiles, {} as PresenceService, {} as ModerationService);
  await client.profiles.getByUsername({
    appId: "forged-app" as AppId, authorizationHeader: "Bearer token", username: "Alice",
  });
  assert.deepEqual(received, { appId: trustedContext.principal.appId, username: "Alice" });
  assert.equal(permission, "profiles.search");
});


test("Game Data facade derives app/player identity from the verified principal and enforces dedicated permissions", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const received: Array<{ method: string; input: unknown }> = [];
  const gameData = {
    get: async (input: unknown) => { received.push({ method: "get", input }); return { data: {}, version: 0 }; },
    update: async (input: unknown) => { received.push({ method: "update", input }); return { data: { bestLevel: 4 }, version: 1 }; },
  } as unknown as import("../src/game-data/game-data.service.js").GameDataService;
  const client = new SocialCoreClient(
    execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService,
    {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService, gameData,
  );
  const forged = {
    appId: "forged-app" as AppId,
    appUserId: "forged-player" as AppUserId,
    authorizationHeader: "Bearer token",
  };
  const patch = { bestLevel: 4 };
  await client.gameData.player.get(forged);
  await client.gameData.player.update({ ...forged, patch });
  assert.deepEqual(received, [
    { method: "get", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId } },
    { method: "update", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, patch } },
  ]);
  assert.deepEqual(calls.map(call => call.permission), ["gameData.player.read", "gameData.player.write"]);
});


test("Game Data collection facade derives app and player identity from the verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  let received: unknown;
  const collections = {
    put: async (input: unknown) => { received = input; return { version: 1 }; },
  } as unknown as GameDataCollectionService;
  const client = new SocialCoreClient(
    execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService,
    {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService,
    undefined, collections,
  );
  await client.gameData.collections.put({
    authorizationHeader: "Bearer token",
    appId: "forged-app" as AppId,
    appUserId: "forged-player" as AppUserId,
    collection: "inventory",
    documentId: "main",
    schemaVersion: 1,
    data: { coins: 3 },
    expectedVersion: 0,
  } as never);
  assert.deepEqual(received, {
    appId: trustedContext.principal.appId,
    appUserId: trustedContext.principal.appUserId,
    collection: "inventory",
    documentId: "main",
    schemaVersion: 1,
    data: { coins: 3 },
    expectedVersion: 0,
  });
  assert.equal(calls[0]?.permission, "gameData.collections.write");
});


test("Game Data wallet facade derives player and app identity from the verified principal", async () => {
  const calls: Array<{ permission: string; args: unknown }> = [];
  const received: Array<{ method: string; input: unknown }> = [];
  const execute: ProtectedExecutor = async (input, operation) => {
    const value = await operation(trustedContext);
    calls.push({ permission: input.permission, args: value });
    return { status: "success", context: trustedContext, value };
  };
  const wallet = {
    balance: async (input: unknown) => { received.push({ method: "balance", input }); return { balanceMinor: "25" }; },
    history: async (input: unknown) => { received.push({ method: "history", input }); return []; },
  } as unknown as import("../src/game-data/game-wallet.service.js").GameWalletService;
  const client = new SocialCoreClient(
    execute, {} as MessagingService, {} as FriendshipService, {} as NotificationsService,
    {} as SessionManagerService, {} as ProfileService, {} as PresenceService, {} as ModerationService,
    undefined, undefined, undefined, wallet,
  );
  const forged = {
    authorizationHeader: "Bearer token",
    appId: "forged-app" as AppId,
    appUserId: "forged-player" as AppUserId,
    currencyCode: "COIN",
  };
  await client.gameData.wallet.balance(forged);
  await client.gameData.wallet.history({ ...forged, limit: 20 });
  assert.deepEqual(received, [
    { method: "balance", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currencyCode: "COIN" } },
    { method: "history", input: { appId: trustedContext.principal.appId, appUserId: trustedContext.principal.appUserId, currencyCode: "COIN", limit: 20 } },
  ]);
  assert.deepEqual(calls.map(call => call.permission), ["gameData.wallet.read", "gameData.wallet.read"]);
});
