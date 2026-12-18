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
import { PostgresPersistenceBase } from "./postgres.persistence.authorization.js";
import { mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson, inTransaction } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresAuthenticationPersistence extends PostgresPersistenceBase {
  async findActiveSessionByAccessTokenHash(input: { readonly appId: AppId; readonly accessTokenHash: string }

  async createSessionAtomically(input: CreateSessionInput): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const s = input.session;
      const r = input.refreshToken;
      await client.query(
        `INSERT INTO social_sessions
         (session_id,app_id,app_user_id,access_token_hash,created_at,access_expires_at,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [s.id,s.appId,s.appUserId,s.accessTokenHash,s.createdAt,s.accessExpiresAt,s.revokedAt],
      );
      await client.query(
        `INSERT INTO social_refresh_tokens
         (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id,r.sessionId,r.familyId,r.tokenHash,r.issuedAt,r.expiresAt,r.consumedAt,r.replacedByTokenId,r.revokedAt],
      );
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: s.appId,
        actor: { type: "user", id: s.appUserId },
        action: "authentication.session_created", resourceType: "session",
        resourceId: s.id, outcome: "success", correlationId: s.id,
        occurredAt: s.createdAt, metadata: { authenticationMethod: "session" },
      });
    });
  }

  async rotateRefreshTokenAtomically(input: RotateRefreshTokenInput): Promise<RefreshRotationResult> {
    return inTransaction(this.pool, async (client) => {
      // All session lifecycle operations lock the session row before refresh-token
      // rows. This prevents a rotation (refresh -> session) from deadlocking with
      // revocation (session -> refresh).
      const owner = await client.query<{ session_id: string; app_id: string }>(
        `SELECT s.session_id,s.app_id
         FROM social_refresh_tokens r
         JOIN social_sessions s ON s.session_id=r.session_id
         WHERE r.token_hash=$1 AND ($2::text IS NULL OR s.app_id=$2)`,
        [input.presentedTokenHash,input.appId ?? null],
      );
      const sessionId = owner.rows[0]?.session_id;
      if (!sessionId) return { status: "not_found" };

      const session = await client.query(
        `SELECT session_id FROM social_sessions
         WHERE session_id=$1 AND ($2::text IS NULL OR app_id=$2)
         FOR UPDATE`,
        [sessionId,input.appId ?? null],
      );
      if (!session.rows[0]) return { status: "not_found" };

      const found = await client.query<RefreshTokenRow>(
        `SELECT r.token_id AS id,r.session_id,r.family_id,r.expires_at,r.consumed_at,r.revoked_at,
                s.app_id,s.app_user_id,s.revoked_at AS session_revoked_at,
                EXISTS (
                  SELECT 1 FROM social_moderation_restrictions mr
                  WHERE mr.app_id=s.app_id AND mr.target_user_id=s.app_user_id AND mr.restriction_type='account'
                    AND mr.revoked_at IS NULL AND mr.expired_at IS NULL
                    AND (mr.expires_at IS NULL OR mr.expires_at>$2)
                ) AS account_restricted
         FROM social_refresh_tokens r
         JOIN social_sessions s ON s.session_id=r.session_id
         WHERE r.token_hash=$1 AND r.session_id=$3
         FOR UPDATE OF r`,
        [input.presentedTokenHash,input.now,sessionId],
      );
      const previous = found.rows[0];
      if (!previous) return { status: "not_found" };
      if (previous.consumed_at) {
        await client.query(
          "UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id=$1",
          [previous.family_id,input.now],
        );
        await client.query(
          "UPDATE social_sessions SET revoked_at=COALESCE(revoked_at,$2) WHERE session_id=$1",
          [previous.session_id,input.now],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: previous.app_id,
          actor: { type: "user", id: previous.app_user_id },
          action: "authentication.refresh_token_reuse_detected",
          resourceType: "session", resourceId: previous.session_id,
          outcome: "denied", reasonCode: "refresh_token_reuse",
          correlationId: previous.session_id, occurredAt: input.now,
          metadata: { sessionRevoked: true },
        });
        return { status: "reuse_detected" };
      }
      if (previous.revoked_at || previous.session_revoked_at || previous.account_restricted) return { status: "revoked" };
      if (previous.expires_at.getTime() <= input.now.getTime()) return { status: "expired" };

      const next = input.nextRefreshToken;
      await client.query(
        `INSERT INTO social_refresh_tokens
         (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,NULL)`,
        [next.id,previous.session_id,previous.family_id,next.tokenHash,next.issuedAt,next.expiresAt],
      );
      await client.query(
        `UPDATE social_refresh_tokens
         SET consumed_at=$2,replaced_by_token_id=$3
         WHERE token_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [previous.id,input.now,next.id],
      );
      await client.query(
        `UPDATE social_sessions SET access_token_hash=$2,access_expires_at=$3
         WHERE session_id=$1 AND revoked_at IS NULL`,
        [previous.session_id,input.nextAccessTokenHash,input.nextAccessExpiresAt],
      );
      return { status: "rotated", sessionId: previous.session_id };
    });
  }

  async listActiveSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly now: Date }

  async revokeOtherSessionsAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly exceptSessionId: string; readonly revokedAt: Date }

  async revokeSessionAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly sessionId: string; readonly revokedAt: Date }

  async provisionAccountAndSessionAtomically(input: import("../authentication/session.types.js").ProvisionAccountAndSessionInput): Promise<{ appUserId: AppUserId; created: boolean }
}
