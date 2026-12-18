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
import { PostgresAuthorizationPersistence } from "./postgres.persistence.authorization.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresAuthenticationPersistence extends PostgresAuthorizationPersistence {
  async findActiveSessionByAccessTokenHash(input: { readonly appId: AppId; readonly accessTokenHash: string }): Promise<{
    readonly sessionId: string; readonly appId: AppId; readonly appUserId: AppUserId; readonly accessExpiresAt: Date;
  } | null> {
    const result = await this.pool.query(
      `SELECT session_id, app_id, app_user_id, access_expires_at
       FROM social_sessions s
       WHERE s.app_id=$1 AND s.access_token_hash=$2 AND s.revoked_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM social_moderation_restrictions mr
           WHERE mr.app_id=s.app_id AND mr.target_user_id=s.app_user_id AND mr.restriction_type='account'
             AND mr.revoked_at IS NULL AND mr.expired_at IS NULL
             AND (mr.expires_at IS NULL OR mr.expires_at>now())
         )
       LIMIT 1`,
      [input.appId, input.accessTokenHash],
    );
    const row = result.rows[0];
    return row ? {
      sessionId: row.session_id,
      appId: row.app_id as AppId,
      appUserId: row.app_user_id as AppUserId,
      accessExpiresAt: row.access_expires_at,
    } : null;
  }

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

  async listActiveSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly now: Date }): Promise<readonly import("../authentication/session.types.js").SessionListItem[]> {
    const result = await this.pool.query(
      `SELECT s.session_id, s.created_at, s.access_expires_at,
              max(r.expires_at) AS refresh_expires_at
       FROM social_sessions s
       JOIN social_refresh_tokens r ON r.session_id=s.session_id
       WHERE s.app_id=$1 AND s.app_user_id=$2 AND s.revoked_at IS NULL
         AND r.revoked_at IS NULL AND r.consumed_at IS NULL AND r.expires_at>$3
       GROUP BY s.session_id, s.created_at, s.access_expires_at
       ORDER BY s.created_at DESC, s.session_id`,
      [input.appId,input.appUserId,input.now],
    );
    return result.rows.map((row) => ({
      sessionId: row.session_id as string,
      createdAt: row.created_at as Date,
      accessExpiresAt: row.access_expires_at as Date,
      refreshExpiresAt: row.refresh_expires_at as Date,
    }));
  }

  async revokeOtherSessionsAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly exceptSessionId: string; readonly revokedAt: Date }): Promise<number> {
    return inTransaction(this.pool, async (client) => {
      // Lock every session for this account in a stable order before changing any
      // row. Concurrent "revoke other sessions" calls can otherwise lock their
      // respective current sessions and deadlock while updating each other's row.
      const current = await client.query(
        `SELECT session_id FROM social_sessions
         WHERE app_id=$1 AND app_user_id=$2 AND revoked_at IS NULL
         ORDER BY session_id
         FOR UPDATE`,
        [input.appId,input.appUserId],
      );
      if (!current.rows.some((row) => row.session_id === input.exceptSessionId)) {
        throw new Error("CURRENT_SESSION_NOT_OWNED_OR_REVOKED");
      }
      const revoked = await client.query(
        `UPDATE social_sessions s
         SET revoked_at=COALESCE(s.revoked_at,$4)
         WHERE s.app_id=$1 AND s.app_user_id=$2 AND s.session_id<>$3
           AND s.revoked_at IS NULL
           AND EXISTS (
             SELECT 1 FROM social_refresh_tokens r
             WHERE r.session_id=s.session_id AND r.revoked_at IS NULL
               AND r.consumed_at IS NULL AND r.expires_at>$4
           )
         RETURNING s.session_id`,
        [input.appId,input.appUserId,input.exceptSessionId,input.revokedAt],
      );
      if (revoked.rowCount) {
        await client.query(
          `UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2)
           WHERE session_id = ANY($1::uuid[])`,
          [revoked.rows.map((row) => row.session_id),input.revokedAt],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.appUserId },
          action: "authentication.sessions_revoked", resourceType: "user_sessions",
          resourceId: input.appUserId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.revokedAt,
          metadata: { revokedCount: revoked.rowCount, exceptSessionId: input.exceptSessionId },
        });
      }
      return revoked.rowCount ?? 0;
    });
  }

  async revokeSessionAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly sessionId: string; readonly revokedAt: Date }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE social_sessions SET revoked_at=COALESCE(revoked_at,$4)
         WHERE session_id=$1 AND app_id=$2 AND app_user_id=$3 RETURNING session_id`,
        [input.sessionId,input.appId,input.appUserId,input.revokedAt],
      );
      if (result.rowCount) {
        await client.query(
          "UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE session_id=$1",
          [input.sessionId,input.revokedAt],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.appUserId },
          action: "authentication.session_revoked", resourceType: "session",
          resourceId: input.sessionId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.revokedAt, metadata: {},
        });
      }
    });
  }

  async provisionAccountAndSessionAtomically(input: import("../authentication/session.types.js").ProvisionAccountAndSessionInput): Promise<{ appUserId: AppUserId; created: boolean }> {
    return inTransaction(this.pool, async (client) => {
      const identity = input.identity;
      const lockKey = JSON.stringify([input.appId, identity.provider, identity.issuer, identity.subject]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [lockKey]);
      const app = await client.query("SELECT status FROM social_apps WHERE app_id=$1 FOR SHARE", [input.appId]);
      if (!app.rows[0] || app.rows[0].status !== "active") throw new Error("APPLICATION_NOT_ACTIVE");
      const existing = await client.query("SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4", [input.appId, identity.provider, identity.issuer, identity.subject]);
      let appUserId: AppUserId, created = false;
      if (existing.rows[0]) appUserId = existing.rows[0].app_user_id as AppUserId;
      else {
        appUserId = input.proposedAppUserId;
        await client.query("INSERT INTO social_app_accounts(app_id,app_user_id,created_at) VALUES($1,$2,$3)", [input.appId, appUserId, identity.verifiedAt]);
        await client.query("INSERT INTO social_external_identities(identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7)", [input.identityId, input.appId, appUserId, identity.provider, identity.issuer, identity.subject, identity.verifiedAt]);
        created = true;
      }
      const session = input.session.session, refresh = input.session.refreshToken;
      await client.query("INSERT INTO social_sessions (session_id,app_id,app_user_id,access_token_hash,created_at,access_expires_at,revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [session.id, input.appId, appUserId, session.accessTokenHash, session.createdAt, session.accessExpiresAt, session.revokedAt]);
      await client.query("INSERT INTO social_refresh_tokens (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [refresh.id, refresh.sessionId, refresh.familyId, refresh.tokenHash, refresh.issuedAt, refresh.expiresAt, refresh.consumedAt, refresh.replacedByTokenId, refresh.revokedAt]);
      if (input.defaultUserRoleId) {
        const assignment = await client.query(
          "INSERT INTO social_user_roles(app_id,app_user_id,role_id,assigned_at,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(app_id,app_user_id,role_id) DO NOTHING",
          [input.appId,appUserId,input.defaultUserRoleId,session.createdAt,"system:account-provisioning"],
        );
        if (assignment.rowCount === 1) {
          await this.appendAuthorizationAudit(client, {
            appId: input.appId, action: "authorization.role_assigned",
            resourceType: "app_user_role", resourceId: appUserId,
            occurredAt: session.createdAt, actorId: "system:account-provisioning",
            metadata: { roleId: input.defaultUserRoleId },
          });
        }
      }
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: appUserId },
        action: "authentication.session_created", resourceType: "session",
        resourceId: session.id, outcome: "success", correlationId: session.id,
        occurredAt: session.createdAt,
        metadata: { authenticationMethod: identity.provider, accountCreated: created },
      });
      return { appUserId, created };
    });
  }
}
