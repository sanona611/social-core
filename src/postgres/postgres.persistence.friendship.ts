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
import { PostgresSecurityPersistence } from "./postgres.persistence.security.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresFriendshipPersistence extends PostgresSecurityPersistence {
  async sendFriendRequest(input: { appId: AppId; requesterId: AppUserId; addresseeId: AppUserId; now: Date }): Promise<FriendshipRecord> {
    if (input.requesterId === input.addresseeId) throw new FriendshipConflictError("You cannot send a friend request to yourself.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.requesterId,input.addresseeId);
      const accounts = await client.query(
        "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
        [input.appId,[input.requesterId,input.addresseeId]],
      );
      if (accounts.rowCount !== 2) throw new FriendshipNotFoundError("One or both accounts do not exist in this application.");
      const blocked = await client.query(
        "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
        [input.appId,input.requesterId,input.addresseeId],
      );
      if (blocked.rowCount) throw new FriendshipPermissionError("A friendship request cannot be sent because one account has blocked the other.");
      const current = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE app_id=$1 AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) FOR UPDATE",
        [input.appId,input.requesterId,input.addresseeId],
      );
      if (current.rows[0]?.status === "pending") throw new FriendshipConflictError("A friend request is already pending.");
      if (current.rows[0]?.status === "accepted") throw new FriendshipConflictError("These accounts are already friends.");
      const result = await client.query<FriendshipRow>(
        `INSERT INTO social_friendships(app_id,requester_id,addressee_id,status,created_at,updated_at)
         VALUES($1,$2,$3,'pending',$4,$4)
         ON CONFLICT (app_id,least_user_id,greatest_user_id) DO UPDATE SET
           requester_id=EXCLUDED.requester_id,addressee_id=EXCLUDED.addressee_id,
           status='pending',created_at=EXCLUDED.created_at,updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [input.appId,input.requesterId,input.addresseeId,input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("FRIENDSHIP_REQUEST_SAVE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.requesterId },
        action: "friendship.request_sent", resourceType: "friendship",
        resourceId: saved.request_id, outcome: "success", correlationId: saved.request_id,
        occurredAt: input.now, metadata: { targetUserId: input.addresseeId },
      });
      return mapFriendship(saved);
    });
  }

  async respondToFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; accept: boolean; now: Date }): Promise<FriendshipRecord> {
    return inTransaction(this.pool, async (client) => {
      // Read the pair first, then acquire the same advisory lock used by block/send/message.
      // This preserves a single lock order and prevents accepting a request concurrently with a block.
      const candidate = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE request_id=$1 AND app_id=$2",
        [input.requestId,input.appId],
      );
      if (!candidate.rows[0]) throw new FriendshipNotFoundError("Friend request was not found.");
      await this.lockFriendshipPair(client,input.appId,candidate.rows[0].requester_id as AppUserId,candidate.rows[0].addressee_id as AppUserId);
      const row = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE request_id=$1 AND app_id=$2 FOR UPDATE",
        [input.requestId,input.appId],
      );
      if (!row.rows[0]) throw new FriendshipNotFoundError("Friend request was not found.");
      if (row.rows[0].addressee_id !== input.actorId) throw new FriendshipPermissionError("Only the recipient can respond to this request.");
      if (row.rows[0].status !== "pending") throw new FriendshipConflictError("This request is no longer pending.");
      if (input.accept) {
        const blocked = await client.query(
          "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
          [input.appId,row.rows[0].requester_id,row.rows[0].addressee_id],
        );
        if (blocked.rowCount) throw new FriendshipPermissionError("A blocked account pair cannot become friends.");
      }
      const result = await client.query<FriendshipRow>(
        "UPDATE social_friendships SET status=$3,updated_at=$4 WHERE request_id=$1 AND app_id=$2 RETURNING *",
        [input.requestId,input.appId,input.accept ? "accepted" : "rejected",input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("FRIENDSHIP_REQUEST_UPDATE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.actorId },
        action: input.accept ? "friendship.request_accepted" : "friendship.request_rejected",
        resourceType: "friendship", resourceId: input.requestId, outcome: "success",
        correlationId: input.requestId, occurredAt: input.now,
        metadata: { requesterId: row.rows[0].requester_id, addresseeId: row.rows[0].addressee_id },
      });
      return mapFriendship(saved);
    });
  }

  async cancelFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; now: Date }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "UPDATE social_friendships SET status='cancelled',updated_at=$4 WHERE request_id=$1 AND app_id=$2 AND requester_id=$3 AND status='pending'",
        [input.requestId,input.appId,input.actorId,input.now],
      );
      if (result.rowCount === 0) {
        const exists = await client.query("SELECT 1 FROM social_friendships WHERE request_id=$1 AND app_id=$2",[input.requestId,input.appId]);
        if (!exists.rowCount) throw new FriendshipNotFoundError("Friend request was not found.");
        throw new FriendshipPermissionError("Only the requester can cancel a pending request.");
      }
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.actorId },
        action: "friendship.request_cancelled", resourceType: "friendship",
        resourceId: input.requestId, outcome: "success", correlationId: input.requestId,
        occurredAt: input.now, metadata: {},
      });
      return true;
    });
  }

  async removeFriendship(input: { appId: AppId; userId: AppUserId; friendId: AppUserId; now: Date }): Promise<boolean> {
    if (input.userId === input.friendId) throw new FriendshipConflictError("Invalid friendship pair.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.userId,input.friendId);
      const result = await client.query(
        "UPDATE social_friendships SET status='removed',updated_at=$4 WHERE app_id=$1 AND status='accepted' AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) RETURNING request_id",
        [input.appId,input.userId,input.friendId,input.now],
      );
      if (result.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.userId },
          action: "friendship.removed", resourceType: "friendship",
          resourceId: result.rows[0].request_id, outcome: "success",
          correlationId: result.rows[0].request_id, occurredAt: input.now,
          metadata: { targetUserId: input.friendId },
        });
      }
      return result.rowCount === 1;
    });
  }

  async blockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId; now: Date }): Promise<void> {
    if (input.blockerId === input.blockedId) throw new FriendshipConflictError("You cannot block yourself.");
    await inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.blockerId,input.blockedId);
      const accounts = await client.query(
        "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
        [input.appId,[input.blockerId,input.blockedId]],
      );
      if (accounts.rowCount !== 2) throw new FriendshipNotFoundError("One or both accounts do not exist in this application.");
      const blocked = await client.query(
        "INSERT INTO social_user_blocks(app_id,blocker_id,blocked_id,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING blocker_id",
        [input.appId,input.blockerId,input.blockedId,input.now],
      );
      await client.query(
        "UPDATE social_friendships SET status='removed',updated_at=$4 WHERE app_id=$1 AND status IN ('pending','accepted') AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2))",
        [input.appId,input.blockerId,input.blockedId,input.now],
      );
      if (blocked.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.blockerId },
          action: "friendship.user_blocked", resourceType: "user_block",
          resourceId: input.blockedId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.now, metadata: {},
        });
      }
    });
  }

  async unblockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "DELETE FROM social_user_blocks WHERE app_id=$1 AND blocker_id=$2 AND blocked_id=$3 RETURNING blocked_id",
        [input.appId,input.blockerId,input.blockedId],
      );
      if (result.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.blockerId },
          action: "friendship.user_unblocked", resourceType: "user_block",
          resourceId: input.blockedId, outcome: "success", correlationId: randomUUID(),
          occurredAt: new Date(), metadata: {},
        });
      }
      return result.rowCount === 1;
    });
  }

  async listFriends(input: { appId: AppId; userId: AppUserId; limit: number; offset: number }): Promise<readonly AppUserId[]> {
    const result = await this.pool.query(
      `SELECT CASE WHEN requester_id=$2 THEN addressee_id ELSE requester_id END AS friend_id
       FROM social_friendships WHERE app_id=$1 AND status='accepted'
       AND (requester_id=$2 OR addressee_id=$2)
       ORDER BY updated_at DESC LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map(row => row.friend_id as AppUserId);
  }

  async listFriendRequests(input: { appId: AppId; userId: AppUserId; direction: "incoming" | "outgoing"; limit: number; offset: number }): Promise<readonly FriendshipRecord[]> {
    const column = input.direction === "incoming" ? "addressee_id" : "requester_id";
    const result = await this.pool.query<FriendshipRow>(
      `SELECT * FROM social_friendships WHERE app_id=$1 AND status='pending' AND ${column}=$2
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map(mapFriendship);
  }

  async isBlocked(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND blocker_id=$2 AND blocked_id=$3",
      [input.appId,input.blockerId,input.blockedId],
    );
    return result.rowCount === 1;
  }
}
