import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { FriendshipService } from "../friendship/friendship.service.js";
import type { MessagingService } from "../messaging/messaging.service.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import type { SessionManagerService } from "../authentication/session-manager.service.js";
import type { ProfileService } from "../profile/profile.service.js";
import type { PresenceService } from "../presence/presence.service.js";
import type { NotificationDeadLetterPage, NotificationOutboxStats } from "../notifications/notifications.types.js";
import type { RequestAuthenticationInput } from "./request-guard.js";
import type { SocialCoreRequestContext } from "./request-context.js";
import type { SocialCoreApiExecution } from "../api-errors/guarded-api-execution.js";

export type ProtectedRequest = RequestAuthenticationInput;

export type ProtectedExecutor = <T>(
  input: RequestAuthenticationInput & { readonly permission: string },
  operation: (context: SocialCoreRequestContext) => Promise<T> | T,
) => Promise<SocialCoreApiExecution<T>>;

/**
 * Tenant-facing facade. Actor and tenant identifiers are always taken from
 * the verified request context; callers cannot supply sender/user/actor IDs.
 */
export class SocialCoreClient {
  readonly messaging: {
    sendMessage(input: ProtectedRequest & { recipientId: AppUserId; clientMessageId: string; body: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<MessagingService["sendMessage"]>>>>;
    openConversation(input: ProtectedRequest & { otherUserId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<MessagingService["openConversation"]>>>>;
    listConversations(input: ProtectedRequest & { limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<MessagingService["listConversations"]>>>>;
    listMessages(input: ProtectedRequest & { conversationId: string; beforeSequence?: string | null; limit?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<MessagingService["listMessages"]>>>>;
    clearHistory(input: ProtectedRequest & { conversationId: string }): Promise<SocialCoreApiExecution<void>>;
  };
  readonly friendships: {
    sendRequest(input: ProtectedRequest & { addresseeId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["sendRequest"]>>>>;
    acceptRequest(input: ProtectedRequest & { requestId: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["acceptRequest"]>>>>;
    rejectRequest(input: ProtectedRequest & { requestId: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["rejectRequest"]>>>>;
    cancelRequest(input: ProtectedRequest & { requestId: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["cancelRequest"]>>>>;
    removeFriend(input: ProtectedRequest & { friendId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["removeFriend"]>>>>;
    listRequests(input: ProtectedRequest & { direction: "incoming" | "outgoing"; limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["listRequests"]>>>>;
    block(input: ProtectedRequest & { blockedId: AppUserId }): Promise<SocialCoreApiExecution<void>>;
    unblock(input: ProtectedRequest & { blockedId: AppUserId }): Promise<SocialCoreApiExecution<boolean>>;
    listFriends(input: ProtectedRequest & { limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<FriendshipService["listFriends"]>>>>;
  };
  readonly sessions: {
    list(input: ProtectedRequest): Promise<SocialCoreApiExecution<Awaited<ReturnType<SessionManagerService["listSessions"]>>>>;
    revoke(input: ProtectedRequest & { sessionId: string }): Promise<SocialCoreApiExecution<void>>;
    revokeOthers(input: ProtectedRequest): Promise<SocialCoreApiExecution<number>>;
  };
  readonly profiles: {
    get(input: ProtectedRequest): Promise<SocialCoreApiExecution<Awaited<ReturnType<ProfileService["get"]>>>>;
    save(input: ProtectedRequest & { username?: string | null; displayName: string; bio?: string | null; avatarUrl?: string | null }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ProfileService["save"]>>>>;
  };
  readonly presence: {
    heartbeat(input: ProtectedRequest): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["heartbeat"]>>>>;
    disconnect(input: ProtectedRequest): Promise<SocialCoreApiExecution<boolean>>;
    setPrivacy(input: ProtectedRequest & { visibility: "everyone" | "friends" | "nobody"; showLastSeen: boolean }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["setPrivacy"]>>>>;
    get(input: ProtectedRequest & { targetId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["get"]>>>>;
    friends(input: ProtectedRequest & { limit?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["friends"]>>>>;
  };
  readonly notifications: {
    list(input: ProtectedRequest & { before?: string | null; limit?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<NotificationsService["list"]>>>>;
    unreadCount(input: ProtectedRequest): Promise<SocialCoreApiExecution<number>>;
    markRead(input: ProtectedRequest & { notificationId: string }): Promise<SocialCoreApiExecution<boolean>>;
  };

  constructor(
    private readonly execute: ProtectedExecutor,
    messaging: MessagingService,
    friendships: FriendshipService,
    notifications: NotificationsService,
    sessions: SessionManagerService,
    profiles: ProfileService,
    presence: PresenceService,
  ) {
    this.messaging = {
      sendMessage: input => this.execute({ ...input, permission: "messaging.send" }, context =>
        messaging.sendMessage({ appId: context.principal.appId, senderId: context.principal.appUserId, recipientId: input.recipientId, clientMessageId: input.clientMessageId, body: input.body })),
      openConversation: input => this.execute({ ...input, permission: "messaging.create" }, context =>
        messaging.openConversation({ appId: context.principal.appId, actorId: context.principal.appUserId, otherUserId: input.otherUserId })),
      listConversations: input => this.execute({ ...input, permission: "messaging.read" }, context =>
        messaging.listConversations({ appId: context.principal.appId, userId: context.principal.appUserId, ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      listMessages: input => this.execute({ ...input, permission: "messaging.read" }, context =>
        messaging.listMessages({ appId: context.principal.appId, actorId: context.principal.appUserId, conversationId: input.conversationId, ...(input.beforeSequence === undefined ? {} : { beforeSequence: input.beforeSequence }), ...(input.limit === undefined ? {} : { limit: input.limit }) })),
      clearHistory: input => this.execute({ ...input, permission: "messaging.manageHistory" }, context =>
        messaging.clearHistory({ appId: context.principal.appId, actorId: context.principal.appUserId, conversationId: input.conversationId })),
    };
    this.friendships = {
      sendRequest: input => this.execute({ ...input, permission: "friendships.request" }, context =>
        friendships.sendRequest({ appId: context.principal.appId, requesterId: context.principal.appUserId, addresseeId: input.addresseeId })),
      acceptRequest: input => this.execute({ ...input, permission: "friendships.respond" }, context =>
        friendships.acceptRequest({ appId: context.principal.appId, actorId: context.principal.appUserId, requestId: input.requestId })),
      rejectRequest: input => this.execute({ ...input, permission: "friendships.respond" }, context =>
        friendships.rejectRequest({ appId: context.principal.appId, actorId: context.principal.appUserId, requestId: input.requestId })),
      cancelRequest: input => this.execute({ ...input, permission: "friendships.request" }, context =>
        friendships.cancelRequest({ appId: context.principal.appId, actorId: context.principal.appUserId, requestId: input.requestId })),
      removeFriend: input => this.execute({ ...input, permission: "friendships.manage" }, context =>
        friendships.removeFriend({ appId: context.principal.appId, userId: context.principal.appUserId, friendId: input.friendId })),
      listRequests: input => this.execute({ ...input, permission: "friendships.read" }, context =>
        friendships.listRequests({ appId: context.principal.appId, userId: context.principal.appUserId, direction: input.direction, ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      block: input => this.execute({ ...input, permission: "friendships.block" }, context =>
        friendships.block({ appId: context.principal.appId, blockerId: context.principal.appUserId, blockedId: input.blockedId })),
      unblock: input => this.execute({ ...input, permission: "friendships.block" }, context =>
        friendships.unblock({ appId: context.principal.appId, blockerId: context.principal.appUserId, blockedId: input.blockedId })),
      listFriends: input => this.execute({ ...input, permission: "friendships.read" }, context =>
        friendships.listFriends({ appId: context.principal.appId, userId: context.principal.appUserId, ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
    };
    this.sessions = {
      list: input => this.execute({ ...input, permission: "sessions.read" }, context =>
        sessions.listSessions({ appId: context.principal.appId, appUserId: context.principal.appUserId, currentSessionId: context.principal.sessionId })),
      revoke: input => this.execute({ ...input, permission: "sessions.revoke" }, context =>
        sessions.revokeSession({ appId: context.principal.appId, appUserId: context.principal.appUserId, sessionId: input.sessionId })),
      revokeOthers: input => this.execute({ ...input, permission: "sessions.revoke" }, context =>
        sessions.revokeOtherSessions({ appId: context.principal.appId, appUserId: context.principal.appUserId, currentSessionId: context.principal.sessionId })),
    };
    this.profiles = {
      get: input => this.execute({ ...input, permission: "profiles.read" }, context =>
        profiles.get({ appId: context.principal.appId, appUserId: context.principal.appUserId })),
      save: input => this.execute({ ...input, permission: "profiles.manage" }, context =>
        profiles.save({ appId: context.principal.appId, appUserId: context.principal.appUserId, displayName: input.displayName,
          ...(input.username === undefined ? {} : { username: input.username }),
          ...(input.bio === undefined ? {} : { bio: input.bio }),
          ...(input.avatarUrl === undefined ? {} : { avatarUrl: input.avatarUrl }) })),
    };
    this.presence = {
      heartbeat: input => this.execute({ ...input, permission: "presence.update" }, context =>
        presence.heartbeat({ appId: context.principal.appId, userId: context.principal.appUserId, sessionId: context.principal.sessionId })),
      disconnect: input => this.execute({ ...input, permission: "presence.update" }, context =>
        presence.disconnect({ appId: context.principal.appId, userId: context.principal.appUserId, sessionId: context.principal.sessionId })),
      setPrivacy: input => this.execute({ ...input, permission: "presence.manage" }, context =>
        presence.setPrivacy({ appId: context.principal.appId, userId: context.principal.appUserId, visibility: input.visibility, showLastSeen: input.showLastSeen })),
      get: input => this.execute({ ...input, permission: "presence.read" }, context =>
        presence.get({ appId: context.principal.appId, viewerId: context.principal.appUserId, targetId: input.targetId })),
      friends: input => this.execute({ ...input, permission: "presence.read" }, context =>
        presence.friends({ appId: context.principal.appId, viewerId: context.principal.appUserId, ...(input.limit === undefined ? {} : { limit: input.limit }) })),
    };
    this.notifications = {
      list: input => this.execute({ ...input, permission: "notifications.read" }, context =>
        notifications.list({ appId: context.principal.appId, userId: context.principal.appUserId, ...(input.before === undefined ? {} : { before: input.before }), ...(input.limit === undefined ? {} : { limit: input.limit }) })),
      unreadCount: input => this.execute({ ...input, permission: "notifications.read" }, context =>
        notifications.unreadCount({ appId: context.principal.appId, userId: context.principal.appUserId })),
      markRead: input => this.execute({ ...input, permission: "notifications.manage" }, context =>
        notifications.markRead({ appId: context.principal.appId, userId: context.principal.appUserId, notificationId: input.notificationId })),
    };
  }
}

/** Operational facade. Do not mount this on tenant-facing routes. */
export class SocialCoreAdmin {
  constructor(readonly notificationOutbox: {
    listDeadLetters(input: { appId: AppId; before?: string | null; limit?: number }): Promise<NotificationDeadLetterPage>;
    requeueDeadLetter(input: { appId: AppId; eventId: string }): Promise<boolean>;
    getStats(input: { appId: AppId }): Promise<NotificationOutboxStats>;
  }) {}
}
