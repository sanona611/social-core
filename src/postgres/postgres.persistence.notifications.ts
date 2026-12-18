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
import { PostgresMessagingPersistence } from "./postgres.persistence.messaging.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresNotificationsPersistence extends PostgresMessagingPersistence {
  async listNotifications(input: { appId: AppId; userId: AppUserId; before: string | null; limit: number }): Promise<NotificationPage> {
    const result = await this.pool.query<NotificationRow>(
      `SELECT * FROM social_notifications WHERE app_id=$1 AND recipient_id=$2
       AND ($3::bigint IS NULL OR notification_sequence<$3::bigint)
       ORDER BY notification_sequence DESC LIMIT $4`,
      [input.appId,input.userId,input.before,input.limit+1],
    );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0,input.limit);
    return { notifications: selected.map(mapNotification),
      nextCursor: hasMore && selected.length ? String(selected[selected.length-1]!.notification_sequence) : null };
  }

  async unreadNotificationCount(input: { appId: AppId; userId: AppUserId }): Promise<number> {
    const result = await this.pool.query(
      "SELECT count(*)::int AS count FROM social_notifications WHERE app_id=$1 AND recipient_id=$2 AND read_at IS NULL",
      [input.appId,input.userId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async markNotificationRead(input: { appId: AppId; userId: AppUserId; notificationId: string; now: Date }): Promise<boolean> {
    const result = await this.pool.query(
      "UPDATE social_notifications SET read_at=COALESCE(read_at,$4) WHERE app_id=$1 AND recipient_id=$2 AND notification_id=$3",
      [input.appId,input.userId,input.notificationId,input.now],
    );
    return result.rowCount === 1;
  }

  async setNotificationPreference(input: { appId: AppId; userId: AppUserId; notificationType: string; enabled: boolean; now: Date }): Promise<NotificationPreference> {
    const result = await this.pool.query<NotificationPreferenceRow>(
      `INSERT INTO social_notification_preferences(app_id,app_user_id,notification_type,enabled,updated_at)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(app_id,app_user_id,notification_type) DO UPDATE
       SET enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at RETURNING *`,
      [input.appId,input.userId,input.notificationType,input.enabled,input.now],
    );
    if (!result.rows[0]) throw new Error("NOTIFICATION_PREFERENCE_SAVE_FAILED");
    return mapNotificationPreference(result.rows[0]);
  }

  async listNotificationPreferences(input: { appId: AppId; userId: AppUserId }): Promise<readonly NotificationPreference[]> {
    const result = await this.pool.query<NotificationPreferenceRow>(
      "SELECT * FROM social_notification_preferences WHERE app_id=$1 AND app_user_id=$2 ORDER BY notification_type",
      [input.appId,input.userId],
    );
    return result.rows.map(mapNotificationPreference);
  }

  async markConversationRead(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<string> {
    return inTransaction(this.pool, async (client) => {
      const member = await client.query(
        "SELECT last_read_sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 FOR UPDATE",
        [input.appId,input.conversationId,input.userId],
      );
      if (!member.rows[0]) throw new NotificationNotFoundError();
      const latest = await client.query(
        "SELECT COALESCE(MAX(message_sequence),0)::text AS sequence FROM social_messages WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,input.conversationId],
      );
      const sequence = String(latest.rows[0]?.sequence ?? "0");
      const updated = await client.query(
        `UPDATE social_conversation_members SET last_read_sequence=GREATEST(last_read_sequence,$4::bigint)
         WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 RETURNING last_read_sequence::text AS sequence`,
        [input.appId,input.conversationId,input.userId,sequence],
      );
      return String(updated.rows[0]?.sequence ?? sequence);
    });
  }

  async getConversationReadState(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<readonly ConversationReadState[]> {
    const membership = await this.pool.query(
      "SELECT 1 FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
      [input.appId,input.conversationId,input.userId],
    );
    if (!membership.rowCount) throw new NotificationNotFoundError();
    const result = await this.pool.query(
      "SELECT app_user_id,last_read_sequence::text AS sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 ORDER BY app_user_id",
      [input.appId,input.conversationId],
    );
    return result.rows.map(row => ({ appUserId: row.app_user_id as AppUserId, lastReadSequence: String(row.sequence) }));
  }

  async getNotificationOutboxStats(input: { appId: AppId; now: Date }): Promise<NotificationOutboxStats> {
    if (!input.appId || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) throw new TypeError("Invalid notification outbox stats query.");
    const result = await this.pool.query(
      `SELECT
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL)::int AS pending,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= $2 AND (locked_until IS NULL OR locked_until <= $2))::int AS ready,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at > $2 AND (locked_until IS NULL OR locked_until <= $2))::int AS scheduled,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND locked_until > $2)::int AS leased,
         count(*) FILTER (WHERE dispatched_at IS NOT NULL)::int AS dispatched,
         count(*) FILTER (WHERE dead_lettered_at IS NOT NULL)::int AS dead_lettered,
         min(created_at) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL) AS oldest_pending_at
       FROM social_notification_outbox WHERE app_id=$1`,
      [input.appId,input.now],
    );
    const row = result.rows[0];
    return { pending:Number(row?.pending ?? 0), ready:Number(row?.ready ?? 0), scheduled:Number(row?.scheduled ?? 0),
      leased:Number(row?.leased ?? 0), dispatched:Number(row?.dispatched ?? 0), deadLettered:Number(row?.dead_lettered ?? 0),
      oldestPendingAt:row?.oldest_pending_at ?? null };
  }

  async claimNotificationOutbox(input: { now: Date; lockUntil: Date; limit: number }): Promise<readonly NotificationOutboxEvent[]> {
    if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())
      || !(input.lockUntil instanceof Date) || !Number.isFinite(input.lockUntil.getTime())
      || input.lockUntil <= input.now || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 1000) {
      throw new TypeError("Invalid notification outbox claim window or limit.");
    }
    // A batch token fences every event in this claim. eventId remains part of
    // every acknowledgement, so a token cannot be used against another event.
    const leaseToken = randomUUID();
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `WITH candidates AS (
           SELECT event_id FROM social_notification_outbox
           WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= $1
             AND (locked_until IS NULL OR locked_until <= $1)
           ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $3
         )
         UPDATE social_notification_outbox o
         SET locked_until=$2, lease_token=$4, attempts=o.attempts+1
         FROM candidates c WHERE o.event_id=c.event_id
         RETURNING o.*`,
        [input.now,input.lockUntil,input.limit,leaseToken],
      );
      return result.rows.map(row => ({
        eventId: row.event_id, appId: row.app_id as AppId, eventKey: row.event_key,
        recipientId: row.recipient_id as AppUserId, eventType: row.event_type,
        payload: row.payload ?? {}, createdAt: row.created_at, attempts: Number(row.attempts),
        leaseToken: row.lease_token,
      }));
    });
  }

  async renewNotificationOutboxLease(input: { eventId: string; leaseToken: string; now: Date; lockUntil: Date }): Promise<boolean> {
    if (!input.eventId || !input.leaseToken || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())
      || !(input.lockUntil instanceof Date) || !Number.isFinite(input.lockUntil.getTime()) || input.lockUntil <= input.now) {
      throw new TypeError("Invalid notification outbox lease renewal.");
    }
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET locked_until=$4
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3
         AND dispatched_at IS NULL AND dead_lettered_at IS NULL`,
      [input.eventId,input.leaseToken,input.now,input.lockUntil],
    );
    return result.rowCount === 1;
  }

  async completeNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date }): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET dispatched_at=$3,locked_until=NULL,lease_token=NULL,last_error=NULL
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3 AND dispatched_at IS NULL`,
      [input.eventId,input.leaseToken,input.now],
    );
    return result.rowCount === 1;
  }

  async failNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date; availableAt: Date; error: string; deadLetter: boolean }): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET available_at=$4,locked_until=NULL,lease_token=NULL,last_error=$5,
           dead_lettered_at=CASE WHEN $6 THEN $3 ELSE NULL END
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3
         AND dispatched_at IS NULL AND dead_lettered_at IS NULL`,
      [input.eventId,input.leaseToken,input.now,input.availableAt,input.error.slice(0,500),input.deadLetter],
    );
    return result.rowCount === 1;
  }

  async listNotificationDeadLetters(input: { appId: AppId; before: string | null; limit: number }): Promise<import("../notifications/notifications.types.js").NotificationDeadLetterPage> {
    if (!input.appId || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new TypeError("Invalid dead-letter query.");
    }
    let cursor: { createdAt: Date; eventId: string } | null = null;
    if (input.before !== null) {
      try {
        const decoded = JSON.parse(Buffer.from(input.before, "base64url").toString("utf8")) as { createdAt?: unknown; eventId?: unknown };
        const createdAt = new Date(String(decoded.createdAt));
        if (!decoded.eventId || !Number.isFinite(createdAt.getTime())) throw new Error();
        cursor = { createdAt, eventId: String(decoded.eventId) };
      } catch { throw new TypeError("Invalid dead-letter cursor."); }
    }
    const result = await this.pool.query(
      `SELECT event_id,app_id,event_key,recipient_id,event_type,attempts,last_error,created_at,dead_lettered_at
       FROM social_notification_outbox
       WHERE app_id=$1 AND dead_lettered_at IS NOT NULL
         AND ($2::timestamptz IS NULL OR (created_at,event_id)<($2,$3))
       ORDER BY created_at DESC,event_id DESC LIMIT $4`,
      [input.appId,cursor?.createdAt ?? null,cursor?.eventId ?? null,input.limit+1],
    );
    const rows = result.rows.slice(0,input.limit);
    const events = rows.map(row => ({
      eventId:row.event_id as string, appId:row.app_id as AppId, eventKey:row.event_key as string,
      recipientId:row.recipient_id as AppUserId, eventType:row.event_type as string,
      attempts:Number(row.attempts), lastError:row.last_error as string|null,
      createdAt:row.created_at as Date, deadLetteredAt:row.dead_lettered_at as Date,
    }));
    const last = events.at(-1);
    const nextCursor = result.rows.length > input.limit && last
      ? Buffer.from(JSON.stringify({createdAt:last.createdAt.toISOString(),eventId:last.eventId})).toString("base64url")
      : null;
    return { events, nextCursor };
  }

  async requeueNotificationDeadLetter(input: { appId: AppId; eventId: string; now: Date }): Promise<boolean> {
    if (!input.appId || !input.eventId || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
      throw new TypeError("Invalid dead-letter requeue input.");
    }
    return inTransaction(this.pool, async client => {
      const updated = await client.query(
        `UPDATE social_notification_outbox
         SET dead_lettered_at=NULL,attempts=0,available_at=$3,locked_until=NULL,lease_token=NULL,last_error=NULL
         WHERE app_id=$1 AND event_id=$2 AND dead_lettered_at IS NOT NULL AND dispatched_at IS NULL
         RETURNING event_id,event_type,attempts`,
        [input.appId,input.eventId,input.now],
      );
      if (!updated.rowCount) return false;
      await this.appendAuditEventWithClient(client,{
        id:randomUUID(),appId:input.appId,actor:{type:"service",id:"notification-outbox-operations"},
        action:"notification.outbox_dead_letter_requeued",resourceType:"notification_outbox_event",
        resourceId:input.eventId,outcome:"success",correlationId:input.eventId,occurredAt:input.now,
        metadata:{eventType:String(updated.rows[0].event_type),attemptsReset:true},
      });
      return true;
    });
  }
}
