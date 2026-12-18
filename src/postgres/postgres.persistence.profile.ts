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
import { PostgresExternalIdentityPersistence } from "./postgres.persistence.external-identity.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresProfilePersistence extends PostgresExternalIdentityPersistence {
  async findByAccount(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<AppProfile | null> {
    const result = await this.pool.query<ProfileRow>(
      "SELECT app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at FROM social_app_profiles WHERE app_id=$1 AND app_user_id=$2",
      [input.appId,input.appUserId],
    );
    return result.rows[0] ? mapProfile(result.rows[0]) : null;
  }

  async findByUsername(input: { readonly appId: AppId; readonly username: string }): Promise<AppProfile | null> {
    const result = await this.pool.query<ProfileRow>(
      "SELECT app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at FROM social_app_profiles WHERE app_id=$1 AND username=$2",
      [input.appId,input.username],
    );
    return result.rows[0] ? mapProfile(result.rows[0]) : null;
  }

  async saveAtomically(profile: AppProfile): Promise<AppProfile> {
    try {
      const result = await this.pool.query<ProfileRow>(
        `INSERT INTO social_app_profiles
         (app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (app_id,app_user_id) DO UPDATE SET
           username=EXCLUDED.username, display_name=EXCLUDED.display_name,
           bio=EXCLUDED.bio, avatar_url=EXCLUDED.avatar_url, updated_at=EXCLUDED.updated_at
         RETURNING app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at`,
        [profile.appId,profile.appUserId,profile.username,profile.displayName,profile.bio,
          profile.avatarUrl,profile.createdAt,profile.updatedAt],
      );
      if (!result.rows[0]) throw new Error("PROFILE_SAVE_FAILED");
      return mapProfile(result.rows[0]);
    } catch (error) {
      if (typeof error === "object" && error !== null && "constraint" in error &&
          (error as { constraint?: string }).constraint === "social_app_profiles_username_unique") {
        throw new ProfileUsernameConflictError();
      }
      throw error;
    }
  }
}
