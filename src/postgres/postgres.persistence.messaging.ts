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
import { PostgresFriendshipPersistence } from "./postgres.persistence.friendship.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresMessagingPersistence extends PostgresFriendshipPersistence {
  async openConversation(input: {
    appId: AppId; participantOneId: AppUserId; participantTwoId: AppUserId; conversationId: string; now: Date;
  }): Promise<ConversationRecord> {
    if (input.participantOneId === input.participantTwoId) throw new MessagingPermissionError("A user cannot open a conversation with themselves.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.participantOneId,input.participantTwoId);
      await this.assertMessagingAllowed(client,input.appId,input.participantOneId,input.participantTwoId,input.now);
      const row = await this.ensureConversation(client,{
        appId:input.appId,first:input.participantOneId,second:input.participantTwoId,
        conversationId:input.conversationId,now:input.now,
      });
      return mapConversation(row);
    });
  }

  async sendMessage(input: {
    appId: AppId; senderId: AppUserId; recipientId: AppUserId;
    messageId: string; clientMessageId: string; body: string; now: Date;
  }): Promise<MessageRecord> {
    if (input.senderId === input.recipientId) throw new MessagingPermissionError("A user cannot message themselves.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.senderId,input.recipientId);
      // Idempotency must not bypass current friendship, block, or moderation policy.
      await this.assertMessagingAllowed(client,input.appId,input.senderId,input.recipientId,input.now);
      const replay = await client.query<MessageRow>(
        `SELECT m.* FROM social_messages m
         JOIN social_conversations c ON c.app_id=m.app_id AND c.conversation_id=m.conversation_id
         WHERE m.app_id=$1 AND m.sender_id=$2 AND m.client_message_id=$3`,
        [input.appId,input.senderId,input.clientMessageId],
      );
      if (replay.rows[0]) {
        const previous = replay.rows[0];
        const pair = await client.query(
          "SELECT 1 FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 AND ((participant_one_id=$3 AND participant_two_id=$4) OR (participant_one_id=$4 AND participant_two_id=$3))",
          [input.appId,previous.conversation_id,input.senderId,input.recipientId],
        );
        if (!pair.rowCount || previous.body !== input.body) throw new MessagingConflictError("clientMessageId was already used for a different message.");
        return mapMessage(previous);
      }

      const conversation = await this.ensureConversation(client,{
        appId:input.appId,first:input.senderId,second:input.recipientId,
        conversationId:input.messageId + "-conversation",now:input.now,
      });
      await client.query(
        "SELECT conversation_id FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 FOR UPDATE",
        [input.appId,conversation.conversation_id],
      );
      const inserted = await client.query<MessageRow>(
        `INSERT INTO social_messages(message_id,app_id,conversation_id,sender_id,client_message_id,body,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (app_id,sender_id,client_message_id) DO NOTHING
         RETURNING *`,
        [input.messageId,input.appId,conversation.conversation_id,input.senderId,input.clientMessageId,input.body,input.now],
      );
      let message = inserted.rows[0];
      if (message) {
        const eventKey = `message:${message.message_id}:recipient:${input.recipientId}`;
        const notificationId = randomUUID();
        const eventId = randomUUID();
        const notificationPayload = JSON.stringify({ conversationId: conversation.conversation_id, messageId: message.message_id });
        const preference = await client.query<{ enabled: boolean }>(
          `SELECT enabled FROM social_notification_preferences
           WHERE app_id=$1 AND app_user_id=$2 AND notification_type='message.received'
           FOR SHARE`,
          [input.appId,input.recipientId],
        );
        const notificationsEnabled = preference.rows[0]?.enabled !== false;
        if (notificationsEnabled) {
          const notificationInsert = await client.query(
            `INSERT INTO social_notifications
             (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
             VALUES ($1,$2,$3,$4,'message.received','پیام جدید','یک پیام جدید دریافت کردید',$5::jsonb,$6)
             ON CONFLICT (app_id,recipient_id,event_key) DO NOTHING`,
            [notificationId,input.appId,input.recipientId,eventKey,notificationPayload,input.now],
          );
          await client.query(
            `INSERT INTO social_notification_outbox
             (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
             VALUES ($1,$2,$3,$4,'message.received',$5::jsonb,$6,$6)
             ON CONFLICT (app_id,event_key) DO NOTHING`,
            [eventId,input.appId,eventKey,input.recipientId,notificationPayload,input.now],
          );
          if (notificationInsert.rowCount !== 1) {
            const existing = await client.query(
              `SELECT 1 FROM social_notifications
               WHERE app_id=$1 AND recipient_id=$2 AND event_key=$3`,
              [input.appId,input.recipientId,eventKey],
            );
            if (!existing.rowCount) throw new Error("MESSAGE_NOTIFICATION_INSERT_FAILED");
          }
        }
      }
      if (!message) {
        const duplicate = await client.query<MessageRow>(
          "SELECT * FROM social_messages WHERE app_id=$1 AND sender_id=$2 AND client_message_id=$3",
          [input.appId,input.senderId,input.clientMessageId],
        );
        message = duplicate.rows[0];
        if (!message || message.conversation_id !== conversation.conversation_id || message.body !== input.body) {
          throw new MessagingConflictError("clientMessageId was already used for a different message.");
        }
      }
      await client.query(
        "UPDATE social_conversations SET updated_at=GREATEST(updated_at,$3) WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,conversation.conversation_id,input.now],
      );
      return mapMessage(message);
    });
  }

  async listConversations(input: {
    appId: AppId; userId: AppUserId; limit: number; offset: number;
  }): Promise<readonly ConversationListItem[]> {
    const result = await this.pool.query(
      `SELECT c.conversation_id,c.app_id,c.updated_at,
              CASE WHEN c.participant_one_id=$2 THEN c.participant_two_id ELSE c.participant_one_id END AS other_user_id,
              m.message_id,m.message_sequence,m.sender_id,m.client_message_id,m.body,m.created_at,m.moderation_removed_at
       FROM social_conversations c
       JOIN social_conversation_members cm
         ON cm.app_id=c.app_id AND cm.conversation_id=c.conversation_id AND cm.app_user_id=$2
       LEFT JOIN LATERAL (
         SELECT message_id,message_sequence,sender_id,client_message_id,body,created_at,moderation_removed_at
         FROM social_messages
         WHERE app_id=c.app_id AND conversation_id=c.conversation_id
           AND message_sequence>cm.cleared_through_sequence
         ORDER BY message_sequence DESC LIMIT 1
       ) m ON TRUE
       WHERE c.app_id=$1
       ORDER BY COALESCE(m.message_sequence,0) DESC,c.updated_at DESC
       LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map((row): ConversationListItem => ({
      conversationId: row.conversation_id,
      appId: row.app_id as AppId,
      otherUserId: row.other_user_id as AppUserId,
      updatedAt: row.updated_at,
      lastMessage: row.message_id ? {
        messageId: row.message_id,
        messageSequence: String(row.message_sequence),
        appId: row.app_id as AppId,
        conversationId: row.conversation_id,
        senderId: row.sender_id as AppUserId,
        clientMessageId: row.client_message_id,
        body: row.moderation_removed_at ? "[پیام حذف شده]" : row.body,
        createdAt: row.created_at,
      } : null,
    }));
  }

  async listMessages(input: {
    appId: AppId; conversationId: string; actorId: AppUserId; beforeSequence: string | null; limit: number;
  }): Promise<MessagePage> {
    const member = await this.pool.query(
      "SELECT cleared_through_sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
      [input.appId,input.conversationId,input.actorId],
    );
    if (!member.rows[0]) throw new MessagingNotFoundError();
    const cleared = String(member.rows[0].cleared_through_sequence);
    const result = await this.pool.query<MessageRow>(
      `SELECT * FROM social_messages
       WHERE app_id=$1 AND conversation_id=$2 AND message_sequence>$3
         AND ($4::bigint IS NULL OR message_sequence<$4::bigint)
       ORDER BY message_sequence DESC LIMIT $5`,
      [input.appId,input.conversationId,cleared,input.beforeSequence,input.limit+1],
    );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0,input.limit);
    const nextCursor = hasMore && selected.length ? String(selected[selected.length-1]!.message_sequence) : null;
    return { messages:selected.reverse().map(mapMessage), nextCursor };
  }

  async clearHistory(input: { appId: AppId; conversationId: string; actorId: AppUserId }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const conversation = await client.query(
        "SELECT conversation_id FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 FOR UPDATE",
        [input.appId,input.conversationId],
      );
      if (!conversation.rowCount) throw new MessagingNotFoundError();
      const member = await client.query(
        "SELECT app_user_id FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 FOR UPDATE",
        [input.appId,input.conversationId,input.actorId],
      );
      if (!member.rowCount) throw new MessagingNotFoundError();
      const latest = await client.query(
        "SELECT COALESCE(MAX(message_sequence),0)::text AS sequence FROM social_messages WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,input.conversationId],
      );
      await client.query(
        "UPDATE social_conversation_members SET cleared_through_sequence=GREATEST(cleared_through_sequence,$4::bigint) WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
        [input.appId,input.conversationId,input.actorId,latest.rows[0]?.sequence ?? "0"],
      );
    });
  }
}
