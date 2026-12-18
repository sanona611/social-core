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
import { PostgresNotificationsPersistence } from "./postgres.persistence.notifications.js";
import { inTransaction, mapConversation, mapMessage, mapFriendship, mapProfile, mapNotification, mapNotificationPreference, stableJson } from "./postgres.persistence.base.js";
import type { ChainHeadRow, RefreshTokenRow, FriendshipRow, ConversationRow, MessageRow, ProfileRow, NotificationRow, NotificationPreferenceRow } from "./postgres.persistence.base.js";

export class PostgresModerationPersistence extends PostgresNotificationsPersistence {
  async executeAction(input: {appId:AppId;actorId:AppUserId;targetUserId:AppUserId|null;messageId:string|null;
    type:ModerationActionType;reasonCode:string;note:string;expiresAt:Date|null;now:Date}): Promise<ModerationAction> {
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.actions.execute' LIMIT 1`,[input.appId,input.actorId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      let targetUserId=input.targetUserId;
      if(input.messageId){
        const message=await client.query("SELECT sender_id,moderation_removed_at FROM social_messages WHERE app_id=$1 AND message_id=$2 FOR UPDATE",[input.appId,input.messageId]);
        if(!message.rows[0]) throw new MessagingNotFoundError("Message was not found in this application.");
        if(message.rows[0].moderation_removed_at) throw new Error("MODERATION_MESSAGE_ALREADY_REMOVED");
        targetUserId=message.rows[0].sender_id as AppUserId;
      }
      if(!targetUserId) throw new Error("MODERATION_TARGET_REQUIRED");
      const actionId=randomUUID();
      const inserted=await client.query(
        `INSERT INTO social_moderation_actions
         (action_id,app_id,actor_id,target_user_id,message_id,action_type,reason_code,note,created_at,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [actionId,input.appId,input.actorId,targetUserId,input.messageId,input.type,input.reasonCode,input.note,input.now,input.expiresAt]);
      if(input.type==="remove_message"){
        await client.query("UPDATE social_messages SET moderation_removed_at=$3,moderation_removed_by=$4,moderation_action_id=$5 WHERE app_id=$1 AND message_id=$2 AND moderation_removed_at IS NULL",
          [input.appId,input.messageId,input.now,input.actorId,actionId]);
      } else if(["restrict_messaging","suspend_account","ban_account"].includes(input.type)){
        await client.query(
          `INSERT INTO social_moderation_restrictions(restriction_id,app_id,target_user_id,action_id,restriction_type,starts_at,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [randomUUID(),input.appId,targetUserId,actionId,input.type==="restrict_messaging"?"messaging":"account",input.now,input.expiresAt]);
      }
      const eventKey=`moderation.action:${actionId}`;
      const notificationPayload=JSON.stringify({actionId,type:input.type,reasonCode:input.reasonCode,expiresAt:input.expiresAt?.toISOString()??null});
      await client.query(
        `INSERT INTO social_notifications
         (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
         VALUES($1,$2,$3,$4,'moderation.action.created','اقدام مدیریتی','یک اقدام مدیریتی درباره حساب شما ثبت شده است.',$5::jsonb,$6)
         ON CONFLICT(app_id,recipient_id,event_key) DO NOTHING`,
        [randomUUID(),input.appId,targetUserId,eventKey,notificationPayload,input.now]);
      await client.query(
        `INSERT INTO social_notification_outbox
         (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
         VALUES($1,$2,$3,$4,'moderation.action.created',$5::jsonb,$6,$6)
         ON CONFLICT(app_id,event_key) DO NOTHING`,
        [randomUUID(),input.appId,eventKey,targetUserId,notificationPayload,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"admin",id:input.actorId},
        action:"moderation.action_executed",resourceType:"moderation_action",resourceId:actionId,outcome:"success",
        correlationId:actionId,occurredAt:input.now,metadata:{type:input.type,targetUserId,messageId:input.messageId,
          reasonCode:input.reasonCode,expiresAt:input.expiresAt?.toISOString()??null}});
      return this.mapModerationAction(inserted.rows[0]);
    });
  }

  async revokeAction(input:{appId:AppId;actorId:AppUserId;actionId:string;reasonCode:string;now:Date}):Promise<boolean>{
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.actions.execute' LIMIT 1`,[input.appId,input.actorId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      const current=await client.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 FOR UPDATE",[input.appId,input.actionId]);
      const row=current.rows[0];
      if(!row) throw new MessagingNotFoundError("Moderation action was not found.");
      if(row.revoked_at) return false;
      if(row.action_type==="remove_message") throw new Error("MODERATION_MESSAGE_REMOVAL_IS_NOT_REVERSIBLE");
      const changed=await client.query(
        "UPDATE social_moderation_actions SET revoked_at=$3,revoked_by=$4,revoke_reason_code=$5 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL RETURNING action_id",
        [input.appId,input.actionId,input.now,input.actorId,input.reasonCode]);
      await client.query("UPDATE social_moderation_restrictions SET revoked_at=$3 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
        [input.appId,input.actionId,input.now]);
      if(changed.rowCount) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,
        actor:{type:"admin",id:input.actorId},action:"moderation.action_revoked",resourceType:"moderation_action",
        resourceId:input.actionId,outcome:"success",correlationId:input.actionId,occurredAt:input.now,metadata:{reasonCode:input.reasonCode}});
      return changed.rowCount===1;
    });
  }

  async listActions(input:{appId:AppId;targetUserId:AppUserId;limit:number;offset:number}):Promise<readonly ModerationAction[]>{
    const result=await this.pool.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND target_user_id=$2 ORDER BY created_at DESC,action_id LIMIT $3 OFFSET $4",
      [input.appId,input.targetUserId,input.limit,input.offset]);
    return result.rows.map(row=>this.mapModerationAction(row));
  }

  async expireRestrictions(input:{now:Date;limit:number}):Promise<number>{
    return inTransaction(this.pool,async client=>{
      const expired=await client.query(
        `WITH candidates AS (
           SELECT restriction_id,app_id,action_id,target_user_id FROM social_moderation_restrictions
           WHERE expired_at IS NULL AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at<=$1
           ORDER BY expires_at FOR UPDATE SKIP LOCKED LIMIT $2
         )
         UPDATE social_moderation_restrictions r SET expired_at=$1 FROM candidates c
         WHERE r.restriction_id=c.restriction_id RETURNING r.app_id,r.action_id,r.target_user_id`,[input.now,input.limit]);
      for(const row of expired.rows) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:row.app_id as AppId,
        actor:{type:"system",id:"moderation-expiry-worker"},action:"moderation.restriction_expired",resourceType:"moderation_action",
        resourceId:row.action_id,outcome:"success",correlationId:row.action_id,occurredAt:input.now,metadata:{targetUserId:row.target_user_id}});
      return expired.rowCount??0;
    });
  }

  async createAppeal(input:{appId:AppId;actionId:string;appellantId:AppUserId;statement:string;now:Date}):Promise<import("../moderation/moderation.types.js").ModerationAppeal>{
    return inTransaction(this.pool,async client=>{
      const action=await client.query(
        "SELECT action_id,action_type,revoked_at FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 AND target_user_id=$3 FOR UPDATE",
        [input.appId,input.actionId,input.appellantId]);
      const row=action.rows[0];
      if(!row || row.action_type==="remove_message" || row.revoked_at) throw new MessagingNotFoundError("This moderation action cannot be appealed.");
      const saved=await client.query(
        `INSERT INTO social_moderation_appeals(appeal_id,app_id,action_id,appellant_id,statement,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'pending',$6,$6) RETURNING *`,
        [randomUUID(),input.appId,input.actionId,input.appellantId,input.statement,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"user",id:input.appellantId},
        action:"moderation.appeal_created",resourceType:"moderation_appeal",resourceId:saved.rows[0].appeal_id,
        outcome:"success",correlationId:input.actionId,occurredAt:input.now,metadata:{actionId:input.actionId}});
      return this.mapModerationAppeal(saved.rows[0]);
    });
  }

  async listOwnAppeals(input:{appId:AppId;appellantId:AppUserId;limit:number;offset:number}):Promise<readonly import("../moderation/moderation.types.js").ModerationAppeal[]>{
    const r=await this.pool.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND appellant_id=$2 ORDER BY created_at DESC,appeal_id LIMIT $3 OFFSET $4",
      [input.appId,input.appellantId,input.limit,input.offset]);
    return r.rows.map(row=>this.mapModerationAppeal(row));
  }

  async listAppealQueue(input:{appId:AppId;reviewerId:AppUserId;limit:number;offset:number}):Promise<readonly import("../moderation/moderation.types.js").ModerationAppeal[]>{
    const permission=await this.pool.query(
      `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
       WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.appeals.review' LIMIT 1`,
      [input.appId,input.reviewerId]);
    if(!permission.rowCount) throw new ModerationPermissionError();
    const r=await this.pool.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND status='pending' ORDER BY created_at,appeal_id LIMIT $2 OFFSET $3",
      [input.appId,input.limit,input.offset]);
    return r.rows.map(row=>this.mapModerationAppeal(row));
  }

  async decideAppeal(input:{appId:AppId;appealId:string;reviewerId:AppUserId;decision:"upheld"|"overturned";decisionNote:string;now:Date}):Promise<import("../moderation/moderation.types.js").ModerationAppeal>{
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.appeals.review' LIMIT 1`,
        [input.appId,input.reviewerId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      const found=await client.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND appeal_id=$2 FOR UPDATE",[input.appId,input.appealId]);
      const appeal=found.rows[0];
      if(!appeal) throw new MessagingNotFoundError("Appeal not found.");
      if(appeal.status!=="pending") throw new Error("MODERATION_APPEAL_ALREADY_DECIDED");
      if(input.decision==="overturned"){
        const action=await client.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 FOR UPDATE",[input.appId,appeal.action_id]);
        if(action.rows[0]?.action_type==="remove_message") throw new Error("MODERATION_MESSAGE_REMOVAL_IS_NOT_REVERSIBLE");
        if(action.rows[0]?.revoked_at==null){
          await client.query("UPDATE social_moderation_actions SET revoked_at=$3,revoked_by=$4,revoke_reason_code='appeal_overturned' WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
            [input.appId,appeal.action_id,input.now,input.reviewerId]);
          await client.query("UPDATE social_moderation_restrictions SET revoked_at=$3 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
            [input.appId,appeal.action_id,input.now]);
        }
      }
      const updated=await client.query(
        "UPDATE social_moderation_appeals SET status=$3,reviewer_id=$4,decision_note=$5,updated_at=$6,decided_at=$6 WHERE app_id=$1 AND appeal_id=$2 RETURNING *",
        [input.appId,input.appealId,input.decision,input.reviewerId,input.decisionNote,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"admin",id:input.reviewerId},
        action:input.decision==="overturned"?"moderation.appeal_overturned":"moderation.appeal_upheld",
        resourceType:"moderation_appeal",resourceId:input.appealId,outcome:"success",correlationId:appeal.action_id,
        occurredAt:input.now,metadata:{actionId:appeal.action_id}});
      return this.mapModerationAppeal(updated.rows[0]);
    });
  }

  async withdrawAppeal(input:{appId:AppId;appealId:string;appellantId:AppUserId;now:Date}):Promise<boolean>{
    return inTransaction(this.pool,async client=>{
      const r=await client.query(
        "UPDATE social_moderation_appeals SET status='withdrawn',updated_at=$4,decided_at=$4 WHERE app_id=$1 AND appeal_id=$2 AND appellant_id=$3 AND status='pending' RETURNING appeal_id",
        [input.appId,input.appealId,input.appellantId,input.now]);
      if(r.rowCount) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"user",id:input.appellantId},
        action:"moderation.appeal_withdrawn",resourceType:"moderation_appeal",resourceId:input.appealId,
        outcome:"success",correlationId:input.appealId,occurredAt:input.now,metadata:{}});
      return r.rowCount===1;
    });
  }

  async createReport(input: { appId: AppId; reporterId: AppUserId; targetUserId: AppUserId | null; messageId: string | null; reason: ModerationReportReason; description: string; now: Date }): Promise<ModerationReport> {
    return inTransaction(this.pool, async (client) => {
      if (input.messageId) {
        const message = await client.query(
          `SELECT 1 FROM social_messages m
           JOIN social_conversation_members cm
             ON cm.app_id=m.app_id AND cm.conversation_id=m.conversation_id
           WHERE m.app_id=$1 AND m.message_id=$2 AND cm.app_user_id=$3`,
          [input.appId,input.messageId,input.reporterId],
        );
        if (!message.rowCount) throw new MessagingNotFoundError("Reported message was not found or is not accessible to this account.");
      }
      const result = await client.query(
        `INSERT INTO social_moderation_reports
         (report_id,app_id,reporter_id,target_user_id,message_id,reason,description,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$8) RETURNING *`,
        [randomUUID(),input.appId,input.reporterId,input.targetUserId,input.messageId,input.reason,input.description,input.now],
      );
      if (!result.rows[0]) throw new Error("MODERATION_REPORT_CREATE_FAILED");
      if (input.messageId) {
        const message = await client.query(
          `SELECT message_id,conversation_id,sender_id,body,created_at,message_sequence
           FROM social_messages WHERE app_id=$1 AND message_id=$2`,
          [input.appId,input.messageId],
        );
        const reported = message.rows[0];
        const context = await client.query(
          `SELECT message_id AS "messageId",sender_id AS "senderId",body,created_at AS "createdAt" FROM social_messages
           WHERE app_id=$1 AND conversation_id=$2 AND message_sequence BETWEEN GREATEST(1,$3::bigint-5) AND $3::bigint+5
           ORDER BY message_sequence`,
          [input.appId,reported.conversation_id,reported.message_sequence],
        );
        await client.query(
          `INSERT INTO social_moderation_report_evidence
           (report_id,app_id,message_id,conversation_id,sender_id,message_body,message_created_at,context_messages,captured_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
          [result.rows[0].report_id,input.appId,reported.message_id,reported.conversation_id,
           reported.sender_id,reported.body,reported.created_at,
           JSON.stringify(context.rows.filter(row=>row.message_id!==reported.message_id)),input.now],
        );
      }
      const moderators = await client.query(
        `SELECT DISTINCT ur.app_user_id FROM social_user_roles ur
         JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND rp.permission='reports.review' AND ur.app_user_id<>$2`,
        [input.appId,input.reporterId],
      );
      for (const moderator of moderators.rows) {
        const notificationId=randomUUID(), eventId=randomUUID();
        const eventKey=`moderation.report:${result.rows[0].report_id}`;
        const outboxEventKey=`${eventKey}:recipient:${moderator.app_user_id}`;
        const payload={reportId:result.rows[0].report_id,reason:input.reason,messageId:input.messageId};
        await client.query(
          `INSERT INTO social_notifications
           (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
           VALUES($1,$2,$3,$4,'moderation.report.created','New moderation report','A report requires review.',$5::jsonb,$6)
           ON CONFLICT(app_id,recipient_id,event_key) DO NOTHING`,
          [notificationId,input.appId,moderator.app_user_id,eventKey,JSON.stringify(payload),input.now],
        );
        await client.query(
          `INSERT INTO social_notification_outbox
           (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
           VALUES($1,$2,$3,$4,'moderation.report.created',$5::jsonb,$6,$6)
           ON CONFLICT(app_id,event_key) DO NOTHING`,
          [eventId,input.appId,outboxEventKey,moderator.app_user_id,JSON.stringify(payload),input.now],
        );
      }
      await this.appendAuditEventWithClient(client, {
        id:randomUUID(), appId:input.appId, actor:{type:"user",id:input.reporterId},
        action:"moderation.report_created", resourceType:"moderation_report",
        resourceId:result.rows[0].report_id, outcome:"success",
        correlationId:result.rows[0].report_id, occurredAt:input.now,
        metadata:{ reason:input.reason, targetType:input.targetUserId ? "user" : "message" },
      });
      return this.mapModerationReport(result.rows[0]);
    });
  }

  async listOwnReports(input: { appId: AppId; reporterId: AppUserId; limit: number; offset: number }): Promise<readonly ModerationReport[]> {
    const result = await this.pool.query(
      "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND reporter_id=$2 ORDER BY created_at DESC,report_id LIMIT $3 OFFSET $4",
      [input.appId,input.reporterId,input.limit,input.offset],
    );
    return result.rows.map(row => this.mapModerationReport(row));
  }

  async listQueue(input: { appId: AppId; reviewerId: AppUserId; status: "open" | "reviewing"; limit: number; offset: number }): Promise<readonly ModerationReport[]> {
    const permission = await this.pool.query(
      `SELECT 1 FROM social_user_roles ur
       JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
       WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='reports.review' LIMIT 1`,
      [input.appId,input.reviewerId],
    );
    if (!permission.rowCount) throw new ModerationPermissionError();
    const result = await this.pool.query(
      "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND status=$2 ORDER BY created_at,report_id LIMIT $3 OFFSET $4",
      [input.appId,input.status,input.limit,input.offset],
    );
    return result.rows.map(row => this.mapModerationReport(row));
  }

  async getEvidence(input: { appId: AppId; reportId: string }): Promise<ModerationEvidence | null> {
    const result = await this.pool.query(
      `SELECT report_id,message_id,conversation_id,sender_id,message_body,message_created_at,context_messages
       FROM social_moderation_report_evidence WHERE app_id=$1 AND report_id=$2`,
      [input.appId,input.reportId],
    );
    const row=result.rows[0];
    if (!row) return null;
    return {
      reportId:row.report_id,
      message:{messageId:row.message_id,conversationId:row.conversation_id,senderId:row.sender_id as AppUserId,body:row.message_body,createdAt:row.message_created_at},
      context:(row.context_messages ?? []).map((item: any)=>({messageId:item.messageId,senderId:item.senderId as AppUserId,body:item.body,createdAt:new Date(item.createdAt)})),
    };
  }

  async reviewReport(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode: string | null; resolutionNote: string | null; now: Date }): Promise<ModerationReport> {
    return inTransaction(this.pool, async (client) => {
      const permission = await client.query(
        `SELECT 1 FROM social_user_roles ur
         JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='reports.review' LIMIT 1`,
        [input.appId,input.reviewerId],
      );
      if (!permission.rowCount) throw new ModerationPermissionError();
      const current = await client.query(
        "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND report_id=$2 FOR UPDATE",
        [input.appId,input.reportId],
      );
      const row = current.rows[0];
      if (!row) throw new MessagingNotFoundError("Moderation report was not found.");
      if (row.status === "resolved" || row.status === "dismissed") throw new Error("MODERATION_REPORT_ALREADY_CLOSED");
      const result = await client.query(
        `UPDATE social_moderation_reports SET status=$3,reviewer_id=$4,resolution_code=$5,
         resolution_note=$6,updated_at=$7,reviewed_at=CASE WHEN $3='reviewing' THEN reviewed_at ELSE $7 END
         WHERE app_id=$1 AND report_id=$2 RETURNING *`,
        [input.appId,input.reportId,input.status,input.reviewerId,input.resolutionCode,input.resolutionNote,input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("MODERATION_REPORT_UPDATE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id:randomUUID(), appId:input.appId, actor:{type:"admin",id:input.reviewerId},
        action:"moderation.report_reviewed", resourceType:"moderation_report",
        resourceId:input.reportId, outcome:"success", correlationId:input.reportId,
        occurredAt:input.now, metadata:{ status:input.status, resolutionCode:input.resolutionCode },
      });
      return this.mapModerationReport(saved);
    });
  }
}
