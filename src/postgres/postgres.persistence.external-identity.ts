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
import { PostgresAuthenticationPersistence } from "./postgres.persistence.authentication.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresExternalIdentityPersistence extends PostgresAuthenticationPersistence {
  async resolveOrCreateAccountAtomically(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId; identity: import("../identity/identity.types.js").VerifiedExternalIdentity }): Promise<{ appUserId: AppUserId; created: boolean }> {
    const identity=input.identity;
    const findExisting=async () => {
      const existing=await this.pool.query(
        "SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4",
        [input.appId,identity.provider,identity.issuer,identity.subject],
      );
      return existing.rows[0] ? existing.rows[0].app_user_id as AppUserId : null;
    };
    try {
      return await inTransaction(this.pool,async(client)=>{
        const app=await client.query("SELECT status FROM social_apps WHERE app_id=$1 FOR SHARE",[input.appId]);
        if (!app.rows[0] || app.rows[0].status!=="active") throw new Error("APPLICATION_NOT_ACTIVE");
        const existing=await client.query(
          "SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4",
          [input.appId,identity.provider,identity.issuer,identity.subject],
        );
        if (existing.rows[0]) return {appUserId:existing.rows[0].app_user_id as AppUserId,created:false};
        await client.query("INSERT INTO social_app_accounts(app_id,app_user_id,created_at) VALUES($1,$2,$3)",
          [input.appId,input.appUserId,identity.verifiedAt]);
        await client.query(
          "INSERT INTO social_external_identities(identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [input.identityId,input.appId,input.appUserId,identity.provider,identity.issuer,identity.subject,identity.verifiedAt],
        );
        return {appUserId:input.appUserId,created:true};
      });
    } catch(error) {
      if (typeof error==="object" && error!==null && "constraint" in error &&
          (error as {constraint?:string}).constraint==="social_external_identities_provider_subject_unique") {
        const winner=await findExisting();
        if (winner) return {appUserId:winner,created:false};
      }
      throw error;
    }
  }

  async attachAtomically(record: ExternalIdentityRecord): Promise<void> {
    await this.pool.query(`INSERT INTO social_external_identities (identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [record.id,record.appId,record.appUserId,record.provider,record.issuer,record.subject,record.verifiedAt]);
  }

  async findByProviderIdentity(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }): Promise<ExternalIdentityRecord | null> {
    const r = await this.pool.query(`SELECT identity_id,app_id,app_user_id,provider,issuer,subject,verified_at FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4`, [input.appId,input.provider,input.issuer,input.subject]);
    const x=r.rows[0]; return x ? {id:x.identity_id as IdentityId,appId:x.app_id as AppId,appUserId:x.app_user_id as AppUserId,provider:x.provider as IdentityProvider,issuer:x.issuer,subject:x.subject,verifiedAt:x.verified_at} : null;
  }

  async listForAccount(input: { appId: AppId; appUserId: AppUserId }): Promise<readonly ExternalIdentityRecord[]> {
    const r=await this.pool.query(`SELECT identity_id,app_id,app_user_id,provider,issuer,subject,verified_at FROM social_external_identities WHERE app_id=$1 AND app_user_id=$2 ORDER BY created_at,identity_id`,[input.appId,input.appUserId]);
    return r.rows.map(x=>({id:x.identity_id as IdentityId,appId:x.app_id as AppId,appUserId:x.app_user_id as AppUserId,provider:x.provider as IdentityProvider,issuer:x.issuer,subject:x.subject,verifiedAt:x.verified_at}));
  }

  async detachAtomically(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId }): Promise<boolean> {
    const r=await this.pool.query(`DELETE FROM social_external_identities WHERE identity_id=$1 AND app_id=$2 AND app_user_id=$3`,[input.identityId,input.appId,input.appUserId]); return r.rowCount===1;
  }
}
