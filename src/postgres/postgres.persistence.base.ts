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


export interface ChainHeadRow extends QueryResultRow { sequence: string; last_hash: string; }
export interface RefreshTokenRow extends QueryResultRow {
  id: string; session_id: string; family_id: string; expires_at: Date;
  consumed_at: Date | null; revoked_at: Date | null; app_id: string; app_user_id: string;
  session_revoked_at: Date | null;
  account_restricted?: boolean;
}
export interface FriendshipRow extends QueryResultRow {
  request_id: string; app_id: string; requester_id: string; addressee_id: string; status: FriendshipStatus;
  created_at: Date; updated_at: Date;
}
export interface ConversationRow extends QueryResultRow {
  conversation_id: string; app_id: string; participant_one_id: string; participant_two_id: string;
  created_at: Date; updated_at: Date;
}
export interface MessageRow extends QueryResultRow {
  message_id: string; message_sequence: string; app_id: string; conversation_id: string;
  sender_id: string; client_message_id: string; body: string; created_at: Date; moderation_removed_at?: Date | null;
}
export interface ProfileRow extends QueryResultRow {
  app_id: string; app_user_id: string; username: string | null; display_name: string;
  bio: string | null; avatar_url: string | null; created_at: Date; updated_at: Date;
}
export interface NotificationRow extends QueryResultRow {
  notification_id: string; app_id: string; recipient_id: string; event_key: string;
  notification_type: string; title: string; body: string; payload: Record<string, unknown>;
  created_at: Date; read_at: Date | null; notification_sequence: string;
}
export interface NotificationPreferenceRow extends QueryResultRow {
  app_id: string; app_user_id: string; notification_type: string; enabled: boolean; updated_at: Date;
}
export function mapConversation(row: ConversationRow): ConversationRecord {
  return { conversationId: row.conversation_id, appId: row.app_id as AppId,
    participantOneId: row.participant_one_id as AppUserId, participantTwoId: row.participant_two_id as AppUserId,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
export function mapMessage(row: MessageRow): MessageRecord {
  return { messageId: row.message_id, messageSequence: String(row.message_sequence),
    appId: row.app_id as AppId, conversationId: row.conversation_id,
    senderId: row.sender_id as AppUserId, clientMessageId: row.client_message_id,
    body: row.moderation_removed_at ? "[پیام حذف شده]" : row.body, createdAt: row.created_at };
}
export function mapFriendship(row: FriendshipRow): FriendshipRecord {
  return { requestId: row.request_id, appId: row.app_id as AppId, requesterId: row.requester_id as AppUserId,
    addresseeId: row.addressee_id as AppUserId, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
export function mapProfile(row: ProfileRow): AppProfile {
  return {
    appId: row.app_id as AppId, appUserId: row.app_user_id as AppUserId,
    username: row.username, displayName: row.display_name, bio: row.bio,
    avatarUrl: row.avatar_url, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
export function mapNotification(row: NotificationRow): NotificationRecord {
  return { notificationId: row.notification_id, appId: row.app_id as AppId,
    recipientId: row.recipient_id as AppUserId, eventKey: row.event_key,
    type: row.notification_type, title: row.title, body: row.body,
    payload: row.payload ?? {}, createdAt: row.created_at, readAt: row.read_at };
}
export function mapNotificationPreference(row: NotificationPreferenceRow): NotificationPreference {
  return { appId: row.app_id as AppId, appUserId: row.app_user_id as AppUserId,
    notificationType: row.notification_type, enabled: row.enabled, updatedAt: row.updated_at };
}
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
}
export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * PostgreSQL adapter for the initial SocialCore persistence ports.
 * Run migrations before constructing services that use this adapter.
 */


abstract class PostgresPersistenceBase {
  constructor(protected readonly pool: Pool) {}

  protected async appendAuthorizationAudit(
    client: PoolClient,
    input: {
      appId: AppId; action: string; resourceType: string; resourceId: string;
      occurredAt: Date; actorId?: string; metadata: Readonly<Record<string, string | number | boolean>>;
    },
  ): Promise<void> {
    const id = randomUUID();
    const event: AuditEvent = {
      id, appId: input.appId,
      actor: { type: "service", id: input.actorId ?? "social-core" },
      action: input.action, resourceType: input.resourceType, resourceId: input.resourceId,
      outcome: "success", correlationId: id, occurredAt: input.occurredAt,
      metadata: input.metadata,
    };
    await this.appendAuditEventWithClient(client, event);
  }

  protected async assertMessagingAllowed(client: PoolClient, appId: AppId, first: AppUserId, second: AppUserId, now: Date): Promise<void> {
    const accounts = await client.query(
      "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
      [appId,[first,second]],
    );
    if (accounts.rowCount !== 2) throw new MessagingNotFoundError("One or both accounts do not exist in this application.");
    const accountRestriction = await client.query(
      `SELECT 1 FROM social_moderation_restrictions
       WHERE app_id=$1 AND target_user_id=ANY($2::varchar[]) AND restriction_type='account'
         AND revoked_at IS NULL AND expired_at IS NULL AND (expires_at IS NULL OR expires_at>$3)
       LIMIT 1`, [appId,[first,second],now],
    );
    if (accountRestriction.rowCount) throw new MessagingPermissionError("An account is currently suspended or banned.");
    const messagingRestriction = await client.query(
      `SELECT 1 FROM social_moderation_restrictions
       WHERE app_id=$1 AND target_user_id=$2 AND restriction_type='messaging'
         AND revoked_at IS NULL AND expired_at IS NULL AND (expires_at IS NULL OR expires_at>$3)
       LIMIT 1`, [appId,first,now],
    );
    if (messagingRestriction.rowCount) throw new MessagingPermissionError("This account is temporarily restricted from messaging.");
    const blocked = await client.query(
      "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
      [appId,first,second],
    );
    if (blocked.rowCount) throw new MessagingPermissionError("A blocked account pair cannot exchange messages.");
    const friendship = await client.query(
      "SELECT 1 FROM social_friendships WHERE app_id=$1 AND status='accepted' AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) FOR UPDATE",
      [appId,first,second],
    );
    if (!friendship.rowCount) throw new MessagingPermissionError("Direct messages are available only between accepted friends.");
  }

  protected async ensureConversation(client: PoolClient, input: {
    appId: AppId; first: AppUserId; second: AppUserId; conversationId: string; now: Date;
  }): Promise<ConversationRow> {
    const result = await client.query<ConversationRow>(
      `INSERT INTO social_conversations(conversation_id,app_id,participant_one_id,participant_two_id,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$5)
       ON CONFLICT (app_id,participant_low_id,participant_high_id)
       DO UPDATE SET updated_at=GREATEST(social_conversations.updated_at,EXCLUDED.updated_at)
       RETURNING *`,
      [input.conversationId,input.appId,input.first,input.second,input.now],
    );
    const conversation = result.rows[0];
    if (!conversation) throw new Error("CONVERSATION_PERSISTENCE_FAILED");
    await client.query(
      `INSERT INTO social_conversation_members(app_id,conversation_id,app_user_id,joined_at)
       VALUES($1,$2,$3,$5),($1,$2,$4,$5) ON CONFLICT DO NOTHING`,
      [input.appId,conversation.conversation_id,input.first,input.second,input.now],
    );
    return conversation;
  }

  protected async lockFriendshipPair(client: PoolClient, appId: AppId, first: AppUserId, second: AppUserId): Promise<void> {
    const pair = [first, second].sort();
    // JSON tuple encoding avoids collisions when identifiers contain delimiters.
    const lockKey = JSON.stringify([appId, pair[0], pair[1]]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
  }

  protected async appendAuditEventWithClient(client: PoolClient, event: AuditEvent): Promise<AuditEvent> {
    event = await validateAuditEvent(event);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [event.appId]);
    const head = await client.query<ChainHeadRow>(
      "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1 FOR UPDATE", [event.appId],
    );
    const sequence = head.rows[0] ? BigInt(head.rows[0].sequence) + 1n : 1n;
    const previousHash = head.rows[0]?.last_hash ?? "0".repeat(64);
    const payload = {
      id:event.id, appId:event.appId, actor:event.actor, action:event.action,
      resourceType:event.resourceType, resourceId:event.resourceId ?? null,
      outcome:event.outcome, reasonCode:event.reasonCode ?? null,
      correlationId:event.correlationId, metadata:event.metadata, occurredAt:event.occurredAt.toISOString(),
    };
    const hash = createHash("sha256").update(previousHash).update(stableJson(payload)).digest("hex");
    await client.query(
      `INSERT INTO social_audit_events
       (id,app_id,sequence,actor_type,actor_id,action,resource_type,resource_id,outcome,reason_code,correlation_id,metadata,occurred_at,previous_hash,event_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`,
      [event.id,event.appId,sequence.toString(),event.actor.type,event.actor.id,event.action,event.resourceType,
        event.resourceId ?? null,event.outcome,event.reasonCode ?? null,event.correlationId,
        JSON.stringify(event.metadata),event.occurredAt,previousHash,hash],
    );
    await client.query(
      `INSERT INTO social_audit_chain_heads (app_id,sequence,last_hash) VALUES ($1,$2,$3)
       ON CONFLICT (app_id) DO UPDATE SET sequence=EXCLUDED.sequence,last_hash=EXCLUDED.last_hash`,
      [event.appId,sequence.toString(),hash],
    );
    return event;
  }

  protected mapModerationAction(row: QueryResultRow): ModerationAction {
    return {actionId:row.action_id,appId:row.app_id as AppId,actorId:row.actor_id as AppUserId,
      targetUserId:row.target_user_id as AppUserId|null,messageId:row.message_id,type:row.action_type as ModerationActionType,
      reasonCode:row.reason_code,note:row.note,createdAt:row.created_at,expiresAt:row.expires_at,revokedAt:row.revoked_at};
  }

  protected mapModerationAppeal(row: QueryResultRow): import("../moderation/moderation.types.js").ModerationAppeal {
    return {appealId:row.appeal_id,appId:row.app_id as AppId,actionId:row.action_id,
      appellantId:row.appellant_id as AppUserId,statement:row.statement,status:row.status,
      reviewerId:row.reviewer_id as AppUserId|null,decisionNote:row.decision_note,
      createdAt:row.created_at,updatedAt:row.updated_at,decidedAt:row.decided_at};
  }

  protected mapModerationReport(row: QueryResultRow): ModerationReport {
    return {
      reportId: row.report_id, appId: row.app_id as AppId, reporterId: row.reporter_id as AppUserId,
      targetUserId: row.target_user_id as AppUserId | null, messageId: row.message_id,
      reason: row.reason as ModerationReportReason, description: row.description,
      status: row.status as ModerationReportStatus, reviewerId: row.reviewer_id as AppUserId | null,
      resolutionCode: row.resolution_code, resolutionNote: row.resolution_note,
      createdAt: row.created_at, updatedAt: row.updated_at, reviewedAt: row.reviewed_at,
    };
  }
}

export { PostgresPersistenceBase };
