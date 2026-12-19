import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { SocialCoreAdminMonitoring } from "../admin/admin-monitoring.service.js";
import type { FriendshipService } from "../friendship/friendship.service.js";
import type { MessagingService } from "../messaging/messaging.service.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import type { SessionManagerService } from "../authentication/session-manager.service.js";
import type { ProfileService } from "../profile/profile.service.js";
import type { PresenceService } from "../presence/presence.service.js";
import type { ModerationService } from "../moderation/moderation.service.js";
import type { ModerationReportReason, ModerationActionType } from "../moderation/moderation.types.js";
import type { NotificationDeadLetterPage, NotificationOutboxStats, NotificationPreference, ConversationReadState } from "../notifications/notifications.types.js";
import type { RequestAuthenticationInput } from "./request-guard.js";
import type { SocialCoreRequestContext } from "./request-context.js";
import type { SocialCoreApiExecution } from "../api-errors/guarded-api-execution.js";
import type { GameDataService } from "../game-data/game-data.service.js";
import type { PlayerGameData, PlayerGameDataDocument } from "../game-data/game-data.types.js";
import type { GameDataCollectionDocument } from "../game-data/game-data-collection.types.js";
import type { GameDataInventoryPage } from "../game-data/game-data-inventory.types.js";
import type { GameDataInventoryService } from "../game-data/game-data-inventory.service.js";
import type { GameDataCollectionService } from "../game-data/game-data-collection.service.js";
import type { GameWalletService } from "../game-data/game-wallet.service.js";
import type { GameWalletBalance, GameWalletLedgerEntry } from "../game-data/game-wallet.types.js";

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
    getById(input: ProtectedRequest & { appUserId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ProfileService["get"]>>>>;
    getByUsername(input: ProtectedRequest & { username: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ProfileService["getByUsername"]>>>>;
    save(input: ProtectedRequest & { username?: string | null; displayName: string; bio?: string | null; avatarUrl?: string | null }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ProfileService["save"]>>>>;
  };
  readonly presence: {
    heartbeat(input: ProtectedRequest): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["heartbeat"]>>>>;
    disconnect(input: ProtectedRequest): Promise<SocialCoreApiExecution<boolean>>;
    setPrivacy(input: ProtectedRequest & { visibility: "everyone" | "friends" | "nobody"; showLastSeen: boolean }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["setPrivacy"]>>>>;
    get(input: ProtectedRequest & { targetId: AppUserId }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["get"]>>>>;
    friends(input: ProtectedRequest & { limit?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<PresenceService["friends"]>>>>;
  };
  readonly moderation: {
    report(input: ProtectedRequest & { targetUserId?: AppUserId | null; messageId?: string | null; reason: ModerationReportReason; description?: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["report"]>>>>;
    myReports(input: ProtectedRequest & { limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["myReports"]>>>>;
    appeal(input: ProtectedRequest & { actionId: string; statement: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["appeal"]>>>>;
    myAppeals(input: ProtectedRequest & { limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["myAppeals"]>>>>;
    withdrawAppeal(input: ProtectedRequest & { appealId: string }): Promise<SocialCoreApiExecution<boolean>>;
    queue(input: ProtectedRequest & { status?: "open" | "reviewing"; limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["queue"]>>>>;
    evidence(input: ProtectedRequest & { reportId: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["evidence"]>>>>;
    review(input: ProtectedRequest & { reportId: string; status: "reviewing" | "resolved" | "dismissed"; resolutionCode?: string | null; resolutionNote?: string | null }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["review"]>>>>;
    act(input: ProtectedRequest & { targetUserId?: AppUserId | null; messageId?: string | null; type: ModerationActionType; reasonCode: string; note?: string; expiresAt?: Date | null }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["act"]>>>>;
    revokeAction(input: ProtectedRequest & { actionId: string; reasonCode: string }): Promise<SocialCoreApiExecution<boolean>>;
    actions(input: ProtectedRequest & { targetUserId: AppUserId; limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["actions"]>>>>;
    appealQueue(input: ProtectedRequest & { limit?: number; offset?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["appealQueue"]>>>>;
    decideAppeal(input: ProtectedRequest & { appealId: string; decision: "upheld" | "overturned"; decisionNote?: string }): Promise<SocialCoreApiExecution<Awaited<ReturnType<ModerationService["decideAppeal"]>>>>;
  };
  readonly gameData: {
    readonly player: {
      get(input: ProtectedRequest): Promise<SocialCoreApiExecution<PlayerGameData>>;
      update(input: ProtectedRequest & { readonly patch: PlayerGameDataDocument }): Promise<SocialCoreApiExecution<PlayerGameData>>;
    };
    readonly wallet: {
      balance(input: ProtectedRequest & { currencyCode: string }): Promise<SocialCoreApiExecution<GameWalletBalance>>;
      history(input: ProtectedRequest & { currencyCode: string; limit?: number }): Promise<SocialCoreApiExecution<readonly GameWalletLedgerEntry[]>>;
    };
    readonly inventory: {
      list(input: ProtectedRequest & { limit?: number }): Promise<SocialCoreApiExecution<GameDataInventoryPage>>;
      equip(input: ProtectedRequest & { slot: string; instanceId: string }): Promise<SocialCoreApiExecution<import("../game-data/game-data-inventory.types.js").GameDataEquippedItem>>;
      unequip(input: ProtectedRequest & { slot: string }): Promise<SocialCoreApiExecution<boolean>>;
    };
    readonly collections: {
      get(input: ProtectedRequest & { collection: string; documentId: string }): Promise<SocialCoreApiExecution<GameDataCollectionDocument | null>>;
      put(input: ProtectedRequest & { collection: string; documentId: string; schemaVersion: number; data: Readonly<Record<string, unknown>>; expectedVersion: number }): Promise<SocialCoreApiExecution<GameDataCollectionDocument>>;
      list(input: ProtectedRequest & { collection: string; cursor?: string | null; limit?: number }): Promise<SocialCoreApiExecution<{ readonly items: readonly GameDataCollectionDocument[]; readonly nextCursor: string | null }>>;
      query(input: ProtectedRequest & { collection: string; schemaVersion: number; field: string; equals: string | number | boolean; cursor?: string | null; limit?: number }): Promise<SocialCoreApiExecution<{ readonly items: readonly GameDataCollectionDocument[]; readonly nextCursor: string | null }>>;
    };
  };
  readonly notifications: {
    list(input: ProtectedRequest & { before?: string | null; limit?: number }): Promise<SocialCoreApiExecution<Awaited<ReturnType<NotificationsService["list"]>>>>;
    unreadCount(input: ProtectedRequest): Promise<SocialCoreApiExecution<number>>;
    markRead(input: ProtectedRequest & { notificationId: string }): Promise<SocialCoreApiExecution<boolean>>;
    listPreferences(input: ProtectedRequest): Promise<SocialCoreApiExecution<readonly NotificationPreference[]>>;
    setPreference(input: ProtectedRequest & { notificationType: string; enabled: boolean }): Promise<SocialCoreApiExecution<NotificationPreference>>;
    markConversationRead(input: ProtectedRequest & { conversationId: string }): Promise<SocialCoreApiExecution<string>>;
    conversationReadState(input: ProtectedRequest & { conversationId: string }): Promise<SocialCoreApiExecution<readonly ConversationReadState[]>>;
  };

  constructor(
    private readonly execute: ProtectedExecutor,
    messaging: MessagingService,
    friendships: FriendshipService,
    notifications: NotificationsService,
    sessions: SessionManagerService,
    profiles: ProfileService,
    presence: PresenceService,
    moderation: ModerationService,
    gameData?: GameDataService,
    gameDataCollections?: GameDataCollectionService,
    gameDataInventory?: GameDataInventoryService,
    gameWallet?: GameWalletService,
  ) {
    this.gameData = {
      player: {
        get: input => gameData
          ? this.execute({ ...input, permission: "gameData.player.read" }, context =>
              gameData.get({ appId: context.principal.appId, appUserId: context.principal.appUserId }))
          : Promise.reject(new Error("Game Data service is not configured.")),
        update: input => gameData
          ? this.execute({ ...input, permission: "gameData.player.write" }, context =>
              gameData.update({ appId: context.principal.appId, appUserId: context.principal.appUserId, patch: input.patch }))
          : Promise.reject(new Error("Game Data service is not configured.")),
      },
      wallet: {
        balance: input => gameWallet
          ? this.execute({ ...input, permission: "gameData.wallet.read" }, context =>
              gameWallet.balance({ appId: context.principal.appId, appUserId: context.principal.appUserId, currencyCode: input.currencyCode }))
          : Promise.reject(new Error("Game Data wallet service is not configured.")),
        history: input => gameWallet
          ? this.execute({ ...input, permission: "gameData.wallet.read" }, context =>
              gameWallet.history({ appId: context.principal.appId, appUserId: context.principal.appUserId, currencyCode: input.currencyCode, ...(input.limit === undefined ? {} : { limit: input.limit }) }))
          : Promise.reject(new Error("Game Data wallet service is not configured.")),
      },
      inventory: {
        list: input => gameDataInventory
          ? this.execute({ ...input, permission: "gameData.inventory.read" }, context =>
              gameDataInventory.list({ appId: context.principal.appId, appUserId: context.principal.appUserId, ...(input.limit === undefined ? {} : { limit: input.limit }) }))
          : Promise.reject(new Error("Game Data inventory service is not configured.")),
        equip: input => gameDataInventory
          ? this.execute({ ...input, permission: "gameData.inventory.equip" }, context =>
              gameDataInventory.equip({ appId: context.principal.appId, appUserId: context.principal.appUserId, slot: input.slot, instanceId: input.instanceId }))
          : Promise.reject(new Error("Game Data inventory service is not configured.")),
        unequip: input => gameDataInventory
          ? this.execute({ ...input, permission: "gameData.inventory.equip" }, context =>
              gameDataInventory.unequip({ appId: context.principal.appId, appUserId: context.principal.appUserId, slot: input.slot }))
          : Promise.reject(new Error("Game Data inventory service is not configured.")),
      },
      collections: {
        get: input => gameDataCollections
          ? this.execute({ ...input, permission: "gameData.collections.read" }, context =>
              gameDataCollections.get({ appId: context.principal.appId, appUserId: context.principal.appUserId, collection: input.collection, documentId: input.documentId }))
          : Promise.reject(new Error("Game Data collection service is not configured.")),
        put: input => gameDataCollections
          ? this.execute({ ...input, permission: "gameData.collections.write" }, context =>
              gameDataCollections.put({ appId: context.principal.appId, appUserId: context.principal.appUserId, collection: input.collection, documentId: input.documentId, schemaVersion: input.schemaVersion, data: input.data, expectedVersion: input.expectedVersion }))
          : Promise.reject(new Error("Game Data collection service is not configured.")),
        list: input => gameDataCollections
          ? this.execute({ ...input, permission: "gameData.collections.read" }, context =>
              gameDataCollections.list({ appId: context.principal.appId, appUserId: context.principal.appUserId, collection: input.collection, ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(input.limit === undefined ? {} : { limit: input.limit }) }))
          : Promise.reject(new Error("Game Data collection service is not configured.")),
        query: input => gameDataCollections
          ? this.execute({ ...input, permission: "gameData.collections.read" }, context =>
              gameDataCollections.query({ appId: context.principal.appId, appUserId: context.principal.appUserId, collection: input.collection, schemaVersion: input.schemaVersion, field: input.field, equals: input.equals, ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(input.limit === undefined ? {} : { limit: input.limit }) }))
          : Promise.reject(new Error("Game Data collection service is not configured.")),
      },
    };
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
      getById: input => this.execute({ ...input, permission: "profiles.read" }, context =>
        profiles.get({ appId: context.principal.appId, appUserId: input.appUserId })),
      getByUsername: input => this.execute({ ...input, permission: "profiles.search" }, context =>
        profiles.getByUsername({ appId: context.principal.appId, username: input.username })),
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
    this.moderation = {
      report: input => this.execute({ ...input, permission: "reports.create" }, context =>
        moderation.report({ appId: context.principal.appId, reporterId: context.principal.appUserId,
          ...(input.targetUserId === undefined ? {} : { targetUserId: input.targetUserId }),
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
          reason: input.reason, ...(input.description === undefined ? {} : { description: input.description }) })),
      myReports: input => this.execute({ ...input, permission: "reports.read.own" }, context =>
        moderation.myReports({ appId: context.principal.appId, reporterId: context.principal.appUserId,
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      appeal: input => this.execute({ ...input, permission: "moderation.appeals.create" }, context =>
        moderation.appeal({ appId: context.principal.appId, appellantId: context.principal.appUserId, actionId: input.actionId, statement: input.statement })),
      myAppeals: input => this.execute({ ...input, permission: "moderation.appeals.read.own" }, context =>
        moderation.myAppeals({ appId: context.principal.appId, appellantId: context.principal.appUserId,
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      withdrawAppeal: input => this.execute({ ...input, permission: "moderation.appeals.withdraw" }, context =>
        moderation.withdrawAppeal({ appId: context.principal.appId, appellantId: context.principal.appUserId, appealId: input.appealId })),
      queue: input => this.execute({ ...input, permission: "reports.review" }, context =>
        moderation.queue({ appId: context.principal.appId, reviewerId: context.principal.appUserId,
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      evidence: input => this.execute({ ...input, permission: "reports.review" }, context =>
        moderation.evidence({ appId: context.principal.appId, reviewerId: context.principal.appUserId, reportId: input.reportId })),
      review: input => this.execute({ ...input, permission: "reports.review" }, context =>
        moderation.review({ appId: context.principal.appId, reviewerId: context.principal.appUserId, reportId: input.reportId, status: input.status,
          ...(input.resolutionCode === undefined ? {} : { resolutionCode: input.resolutionCode }),
          ...(input.resolutionNote === undefined ? {} : { resolutionNote: input.resolutionNote }) })),
      act: input => this.execute({ ...input, permission: "moderation.actions.execute" }, context =>
        moderation.act({ appId: context.principal.appId, actorId: context.principal.appUserId,
          ...(input.targetUserId === undefined ? {} : { targetUserId: input.targetUserId }),
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
          type: input.type, reasonCode: input.reasonCode,
          ...(input.note === undefined ? {} : { note: input.note }), ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }) })),
      revokeAction: input => this.execute({ ...input, permission: "moderation.actions.execute" }, context =>
        moderation.revokeAction({ appId: context.principal.appId, actorId: context.principal.appUserId, actionId: input.actionId, reasonCode: input.reasonCode })),
      actions: input => this.execute({ ...input, permission: "moderation.actions.execute" }, context =>
        moderation.actions({ appId: context.principal.appId, actorId: context.principal.appUserId, targetUserId: input.targetUserId,
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      appealQueue: input => this.execute({ ...input, permission: "moderation.appeals.review" }, context =>
        moderation.appealQueue({ appId: context.principal.appId, reviewerId: context.principal.appUserId,
          ...(input.limit === undefined ? {} : { limit: input.limit }), ...(input.offset === undefined ? {} : { offset: input.offset }) })),
      decideAppeal: input => this.execute({ ...input, permission: "moderation.appeals.review" }, context =>
        moderation.decideAppeal({ appId: context.principal.appId, reviewerId: context.principal.appUserId, appealId: input.appealId, decision: input.decision,
          ...(input.decisionNote === undefined ? {} : { decisionNote: input.decisionNote }) })),
    };
    this.notifications = {
      list: input => this.execute({ ...input, permission: "notifications.read" }, context =>
        notifications.list({ appId: context.principal.appId, userId: context.principal.appUserId, ...(input.before === undefined ? {} : { before: input.before }), ...(input.limit === undefined ? {} : { limit: input.limit }) })),
      unreadCount: input => this.execute({ ...input, permission: "notifications.read" }, context =>
        notifications.unreadCount({ appId: context.principal.appId, userId: context.principal.appUserId })),
      markRead: input => this.execute({ ...input, permission: "notifications.manage" }, context =>
        notifications.markRead({ appId: context.principal.appId, userId: context.principal.appUserId, notificationId: input.notificationId })),
      listPreferences: input => this.execute({ ...input, permission: "notifications.preferences.read" }, context =>
        notifications.listPreferences({ appId: context.principal.appId, userId: context.principal.appUserId })),
      setPreference: input => this.execute({ ...input, permission: "notifications.preferences.manage" }, context =>
        notifications.setPreference({ appId: context.principal.appId, userId: context.principal.appUserId, notificationType: input.notificationType, enabled: input.enabled })),
      markConversationRead: input => this.execute({ ...input, permission: "notifications.readReceipts.update" }, context =>
        notifications.markConversationRead({ appId: context.principal.appId, userId: context.principal.appUserId, conversationId: input.conversationId })),
      conversationReadState: input => this.execute({ ...input, permission: "notifications.readReceipts.read" }, context =>
        notifications.conversationReadState({ appId: context.principal.appId, userId: context.principal.appUserId, conversationId: input.conversationId })),
    };
  }
}

/** Operational facade. Do not mount this on tenant-facing routes. */
export class SocialCoreAdmin {
  constructor(readonly notificationOutbox: {
    listDeadLetters(input: { appId: AppId; before?: string | null; limit?: number }): Promise<NotificationDeadLetterPage>;
    requeueDeadLetter(input: { appId: AppId; eventId: string }): Promise<boolean>;
    getStats(input: { appId: AppId }): Promise<NotificationOutboxStats>;
  }, readonly monitoring: SocialCoreAdminMonitoring) {}
}
