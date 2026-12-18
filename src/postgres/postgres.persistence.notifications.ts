import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AuditEvent, AuditLogPort } from "../audit/audit.types.js";
import { validateAuditEvent } from "../audit/audit.service.js";
import type { AuditChainVerification, AuditChainVerificationPort } from "../audit/audit-verification.types.js";
import type { SessionManagementPort, CreateSessionInput, RotateRefreshTokenInput, RefreshRotationResult } from "../authentication/session.types.js";
import type { AccessTokenAuthenticationPort } from "../authentication/access-token-authenticator.service.js";
import type { TelegramInitDataReplayStore } from "../authentication/telegram-mini-app-verifier.js";
import type { AuthorizationPort, AppRole, RoleAssignment } from "../authorization/authorization.service.js";
import type { ExternalIdentityRepository } from "../external-identity/index.js";
import type { ExternalIdentityRecord, IdentityId, IdentityProvider } from "../identity/identity.types.js";
import type { AppProfile, ProfileRepository } from "../profile/profile.types.js";
import { ProfileUsernameConflictError } from "../profile/profile.types.js";
import type { FriendshipPort, FriendshipRecord, FriendshipStatus } from "../friendship/friendship.types.js";
import { FriendshipConflictError, FriendshipNotFoundError, FriendshipPermissionError } from "../friendship/friendship.types.js";
import type { ConversationRecord, ConversationListItem, MessageRecord, MessagePage, MessagingPort } from "../messaging/messaging.types.js";
import type { NotificationPort, NotificationRecord, NotificationPreference, NotificationPage, NotificationOutboxEvent, ConversationReadState, NotificationOutboxStats } from "../notifications/notifications.types.js";
import { NotificationNotFoundError } from "../notifications/notifications.types.js";
import { MessagingConflictError, MessagingNotFoundError, MessagingPermissionError } from "../messaging/messaging.types.js";
import type { ModerationPort, ModerationReport, ModerationReportReason, ModerationReportStatus, ModerationEvidence, ModerationAction, ModerationActionType } from "../moderation/moderation.types.js";
import { ModerationPermissionError } from "../moderation/moderation.types.js";
import { PostgresPersistenceBase } from "./postgres.persistence.security.js";
import { mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresNotificationsPersistence extends PostgresPersistenceBase {
  async listNotifications(input: { appId: AppId; userId: AppUserId; before: string | null; limit: number }

  async unreadNotificationCount(input: { appId: AppId; userId: AppUserId }

  async markNotificationRead(input: { appId: AppId; userId: AppUserId; notificationId: string; now: Date }

  async setNotificationPreference(input: { appId: AppId; userId: AppUserId; notificationType: string; enabled: boolean; now: Date }

  async listNotificationPreferences(input: { appId: AppId; userId: AppUserId }

  async markConversationRead(input: { appId: AppId; conversationId: string; userId: AppUserId }

  async getConversationReadState(input: { appId: AppId; conversationId: string; userId: AppUserId }

  async getNotificationOutboxStats(input: { appId: AppId; now: Date }

  async claimNotificationOutbox(input: { now: Date; lockUntil: Date; limit: number }

  async renewNotificationOutboxLease(input: { eventId: string; leaseToken: string; now: Date; lockUntil: Date }

  async completeNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date }

  async failNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date; availableAt: Date; error: string; deadLetter: boolean }

  async listNotificationDeadLetters(input: { appId: AppId; before: string | null; limit: number }

  async requeueNotificationDeadLetter(input: { appId: AppId; eventId: string; now: Date }
}
