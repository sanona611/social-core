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
import { PostgresProfilePersistence } from "./postgres.persistence.profile.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresSecurityPersistence extends PostgresProfilePersistence {
  async issue(appId: AppId, nonce: string, expiresAt: Date, now: Date): Promise<void> {
    if (!appId || typeof nonce !== "string" || nonce.length < 16 || nonce.length > 512 ||
        !(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) ||
        !(now instanceof Date) || !Number.isFinite(now.getTime()) || expiresAt <= now) {
      throw new TypeError("Invalid credential nonce issuance request.");
    }
    const digest = createHash("sha256").update(nonce, "utf8").digest("hex");
    await this.pool.query("DELETE FROM social_credential_nonces WHERE expires_at <= $1", [now]);
    await this.pool.query(
      "INSERT INTO social_credential_nonces (app_id, digest, expires_at, created_at) VALUES ($1,$2,$3,$4)",
      [appId, digest, expiresAt, now],
    );
  }

  async consume(appId: AppId, nonce: string): Promise<boolean> {
    if (!appId || typeof nonce !== "string" || nonce.length < 16 || nonce.length > 512) return false;
    const digest = createHash("sha256").update(nonce, "utf8").digest("hex");
    const now = new Date();
    const result = await this.pool.query(
      `UPDATE social_credential_nonces SET consumed_at=$3
       WHERE app_id=$1 AND digest=$2 AND consumed_at IS NULL AND expires_at>$3
       RETURNING digest`,
      [appId, digest, now],
    );
    return result.rowCount === 1;
  }

  async consumeOnce(input: { readonly digest: string; readonly expiresAt: Date; readonly now: Date }): Promise<boolean> {
    if (!/^[0-9a-f]{64}$/.test(input.digest)) throw new TypeError("Invalid Telegram initData replay digest.");
    return inTransaction(this.pool, async (client) => {
      await client.query("DELETE FROM social_telegram_initdata_replays WHERE expires_at <= $1", [input.now]);
      const inserted = await client.query(
        `INSERT INTO social_telegram_initdata_replays (digest, expires_at, created_at)
         VALUES ($1, $2, $3) ON CONFLICT (digest) DO NOTHING RETURNING digest`,
        [input.digest, input.expiresAt, input.now],
      );
      return inserted.rowCount === 1;
    });
  }

  async pruneExpiredSecurityArtifacts(input: { readonly now: Date; readonly limit?: number }): Promise<{ readonly credentialNoncesDeleted: number; readonly telegramReplaysDeleted: number }> {
    if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
      throw new TypeError("A valid security-artifact cleanup timestamp is required.");
    }
    const limit = input.limit ?? 500;
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
      throw new TypeError("Security-artifact cleanup limit must be between 1 and 5000.");
    }
    return inTransaction(this.pool, async (client) => {
      const nonces = await client.query(
        `WITH expired AS (
           SELECT ctid FROM social_credential_nonces
           WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM social_credential_nonces n USING expired
         WHERE n.ctid = expired.ctid RETURNING 1`,
        [input.now, limit],
      );
      const replays = await client.query(
        `WITH expired AS (
           SELECT ctid FROM social_telegram_initdata_replays
           WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM social_telegram_initdata_replays r USING expired
         WHERE r.ctid = expired.ctid RETURNING 1`,
        [input.now, limit],
      );
      return { credentialNoncesDeleted: nonces.rowCount ?? 0, telegramReplaysDeleted: replays.rowCount ?? 0 };
    });
  }

  async verifyChain(appId: string): Promise<AuditChainVerification> {
    return inTransaction(this.pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const events = await client.query<{
        id:string; app_id:string; sequence:string; actor_type:"user"|"admin"|"service"|"system"; actor_id:string;
        action:string; resource_type:string; resource_id:string|null; outcome:"success"|"denied"|"failure";
        reason_code:string|null; correlation_id:string; metadata:Record<string,unknown>; occurred_at:Date;
        previous_hash:string; event_hash:string;
      }>(
        `SELECT id,app_id,sequence,actor_type,actor_id,action,resource_type,resource_id,outcome,
                reason_code,correlation_id,metadata,occurred_at,previous_hash,event_hash
         FROM social_audit_events WHERE app_id=$1 ORDER BY sequence ASC`, [appId],
      );
      const head = await client.query<ChainHeadRow>(
        "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1", [appId],
      );
      let previousHash = "0".repeat(64);
      let expectedSequence = 1n;
      let checkedEvents = 0;
      let failure: AuditChainVerification["failure"] = null;
      let firstInvalidSequence: string | null = null;
      for (const row of events.rows) {
        const sequence = BigInt(row.sequence);
        if (sequence !== expectedSequence) { failure="sequence_gap"; firstInvalidSequence=row.sequence; break; }
        if (row.previous_hash !== previousHash) { failure="previous_hash_mismatch"; firstInvalidSequence=row.sequence; break; }
        const payload = {
          id:row.id, appId:row.app_id, actor:{type:row.actor_type,id:row.actor_id}, action:row.action,
          resourceType:row.resource_type, resourceId:row.resource_id, outcome:row.outcome,
          reasonCode:row.reason_code, correlationId:row.correlation_id, metadata:row.metadata,
          occurredAt:row.occurred_at.toISOString(),
        };
        const calculated = createHash("sha256").update(previousHash).update(stableJson(payload)).digest("hex");
        if (calculated !== row.event_hash) { failure="event_hash_mismatch"; firstInvalidSequence=row.sequence; break; }
        previousHash=row.event_hash;
        expectedSequence++;
        checkedEvents++;
      }
      const expectedHeadSequence=(expectedSequence-1n).toString();
      const actualHeadSequence=head.rows[0]?.sequence ?? "0";
      if (!failure && (actualHeadSequence !== expectedHeadSequence ||
          (head.rows[0]?.last_hash ?? "0".repeat(64)) !== previousHash)) {
        failure="head_mismatch";
        firstInvalidSequence=expectedHeadSequence === "0" ? null : expectedHeadSequence;
      }
      return {appId,valid:failure===null,checkedEvents,
        firstInvalidSequence,failure,expectedHeadSequence,actualHeadSequence};
    });
  }

  async appendAtomically(event: AuditEvent): Promise<AuditEvent> {
    return inTransaction(this.pool, async (client) => this.appendAuditEventWithClient(client, event));
  }
}
