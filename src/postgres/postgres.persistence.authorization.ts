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
import { PostgresPersistenceBase } from "./postgres.persistence.base.js";
import { mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson, inTransaction } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresAuthorizationPersistence extends PostgresPersistenceBase {
  async defineRoleAtomically(input: { appId: AppId; roleId: string; name: string; permissions: readonly string[]; createdAt: Date }

  async assignRoleAtomically(input: RoleAssignment): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "INSERT INTO social_user_roles(app_id,app_user_id,role_id,assigned_at,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(app_id,app_user_id,role_id) DO NOTHING",
        [input.appId,input.appUserId,input.roleId,input.assignedAt,input.assignedBy],
      );
      if (result.rowCount === 1) {
        await this.appendAuthorizationAudit(client, {
          appId: input.appId, action: "authorization.role_assigned", resourceType: "app_user_role",
          resourceId: input.appUserId, occurredAt: input.assignedAt,
          actorId: input.assignedBy, metadata: { roleId: input.roleId },
        });
      }
    });
  }

  async revokeRoleAtomically(input: { appId: AppId; appUserId: AppUserId; roleId: string }

  async hasPermission(input: { appId: AppId; appUserId: AppUserId; permission: string }
}
