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
import { PostgresPersistenceBase } from "./postgres.persistence.notifications.js";
import { mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresModerationPersistence extends PostgresPersistenceBase {
  async executeAction(input: {appId:AppId;actorId:AppUserId;targetUserId:AppUserId|null;messageId:string|null;
    type:ModerationActionType;reasonCode:string;note:string;expiresAt:Date|null;now:Date}

  async revokeAction(input:{appId:AppId;actorId:AppUserId;actionId:string;reasonCode:string;now:Date}

  async listActions(input:{appId:AppId;targetUserId:AppUserId;limit:number;offset:number}

  async expireRestrictions(input:{now:Date;limit:number}

  async createAppeal(input:{appId:AppId;actionId:string;appellantId:AppUserId;statement:string;now:Date}

  async listOwnAppeals(input:{appId:AppId;appellantId:AppUserId;limit:number;offset:number}

  async listAppealQueue(input:{appId:AppId;reviewerId:AppUserId;limit:number;offset:number}

  async decideAppeal(input:{appId:AppId;appealId:string;reviewerId:AppUserId;decision:"upheld"|"overturned";decisionNote:string;now:Date}

  async withdrawAppeal(input:{appId:AppId;appealId:string;appellantId:AppUserId;now:Date}

  async createReport(input: { appId: AppId; reporterId: AppUserId; targetUserId: AppUserId | null; messageId: string | null; reason: ModerationReportReason; description: string; now: Date }

  async listOwnReports(input: { appId: AppId; reporterId: AppUserId; limit: number; offset: number }

  async listQueue(input: { appId: AppId; reviewerId: AppUserId; status: "open" | "reviewing"; limit: number; offset: number }

  async getEvidence(input: { appId: AppId; reportId: string }

  async reviewReport(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode: string | null; resolutionNote: string | null; now: Date }
}
