import { randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export type ModerationReason = "harassment" | "spam" | "hate" | "impersonation" | "inappropriate_content" | "threats" | "other";
export type ReportStatus = "open" | "reviewing" | "resolved" | "dismissed";
export type ModerationActionType = "warn" | "remove_message" | "restrict_messaging" | "suspend_account" | "ban_account";
export interface ModerationReport {
  readonly id: string; readonly reporterId: string; readonly targetUserId: string | null;
  readonly messageId: string | null; readonly reason: ModerationReason; readonly description: string;
  readonly status: ReportStatus; readonly reviewerId: string | null; readonly resolutionCode: string | null;
  readonly createdAt: Date; readonly updatedAt: Date;
}
export interface ModerationEvidence {
  readonly reportId: string; readonly messageId: string; readonly senderId: string;
  readonly body: string; readonly createdAt: Date; readonly context: readonly Readonly<Record<string, unknown>>[];
}
export interface ModerationAction {
  readonly id: string; readonly actorId: string; readonly targetUserId: string;
  readonly messageId: string | null; readonly type: ModerationActionType; readonly reasonCode: string;
  readonly note: string; readonly createdAt: Date; readonly expiresAt: Date | null; readonly revokedAt: Date | null;
}
export interface ModerationAppeal {
  readonly id: string; readonly actionId: string; readonly appellantId: string; readonly statement: string;
  readonly status: "pending" | "upheld" | "overturned" | "withdrawn"; readonly reviewerId: string | null;
  readonly decisionNote: string | null; readonly createdAt: Date; readonly decidedAt: Date | null;
}
export interface ModerationServices {
  reportUser(actor: ActorContext, targetUserId: string, reason: ModerationReason, description?: string): Promise<ModerationReport>;
  reportMessage(actor: ActorContext, messageId: string, reason: ModerationReason, description?: string): Promise<ModerationReport>;
  myReports(actor: ActorContext, limit?: number): Promise<readonly ModerationReport[]>;
  queue(actor: ActorContext, limit?: number): Promise<readonly ModerationReport[]>;
  evidence(actor: ActorContext, reportId: string): Promise<ModerationEvidence | null>;
  review(actor: ActorContext, reportId: string, status: Exclude<ReportStatus, "open">, resolutionCode?: string): Promise<ModerationReport>;
  executeAction(actor: ActorContext, input: { targetUserId?: string; messageId?: string; type: ModerationActionType; reasonCode: string; note?: string; expiresAt?: Date }): Promise<ModerationAction>;
  revokeAction(actor: ActorContext, actionId: string, reasonCode: string): Promise<boolean>;
  appeal(actor: ActorContext, actionId: string, statement: string): Promise<ModerationAppeal>;
  myAppeals(actor: ActorContext): Promise<readonly ModerationAppeal[]>;
  withdrawAppeal(actor: ActorContext, appealId: string): Promise<boolean>;
  appealQueue(actor: ActorContext, limit?: number): Promise<readonly ModerationAppeal[]>;
  decideAppeal(actor: ActorContext, appealId: string, decision: "upheld" | "overturned", note?: string): Promise<ModerationAppeal>;
}
export class ModerationError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_FOUND" | "FORBIDDEN" | "CONFLICT", message: string) { super(message); this.name = "ModerationError"; }
}
interface Row { [key: string]: unknown }
const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 128;
const reasons = new Set<ModerationReason>(["harassment","spam","hate","impersonation","inappropriate_content","threats","other"]);
const actions = new Set<ModerationActionType>(["warn","remove_message","restrict_messaging","suspend_account","ban_account"]);
const date = (v: unknown): Date => new Date(v as string | Date);
const mapReport = (r: Row): ModerationReport => Object.freeze({
  id: String(r.report_id), reporterId: String(r.reporter_id), targetUserId: r.target_user_id as string | null,
  messageId: r.message_id as string | null, reason: r.reason as ModerationReason, description: String(r.description),
  status: r.status as ReportStatus, reviewerId: r.reviewer_id as string | null, resolutionCode: r.resolution_code as string | null,
  createdAt: date(r.created_at), updatedAt: date(r.updated_at),
});
const mapAction = (r: Row): ModerationAction => Object.freeze({
  id: String(r.action_id), actorId: String(r.actor_id), targetUserId: String(r.target_user_id),
  messageId: r.message_id as string | null, type: r.action_type as ModerationActionType, reasonCode: String(r.reason_code),
  note: String(r.note), createdAt: date(r.created_at), expiresAt: r.expires_at == null ? null : date(r.expires_at),
  revokedAt: r.revoked_at == null ? null : date(r.revoked_at),
});
const mapAppeal = (r: Row): ModerationAppeal => Object.freeze({
  id: String(r.appeal_id), actionId: String(r.action_id), appellantId: String(r.appellant_id), statement: String(r.statement),
  status: r.status as ModerationAppeal["status"], reviewerId: r.reviewer_id as string | null,
  decisionNote: r.decision_note as string | null, createdAt: date(r.created_at), decidedAt: r.decided_at == null ? null : date(r.decided_at),
});

export function createModerationModule(options: {
  readonly database: DatabaseAdapter;
  readonly authorizeReviewer: (actor: ActorContext, permission: "reports.review" | "moderation.actions.execute" | "moderation.appeals.review") => Promise<boolean>;
}): SocialModule<ModerationServices> {
  if (typeof options.authorizeReviewer !== "function") throw new TypeError("Moderation requires an explicit reviewer authorization function.");
  return {
    name: "moderation",
    dependencies: ["profiles", "messaging"],
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext) => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new ModerationError("INVALID_INPUT", "Actor belongs to another application.");
      };
      const reviewer = async (actor: ActorContext, permission: "reports.review" | "moderation.actions.execute" | "moderation.appeals.review") => {
        if (!await options.authorizeReviewer(actor, permission)) throw new ModerationError("FORBIDDEN", "Moderation permission is required.");
      };
      const validateReport = (target: string, reason: ModerationReason, description: string) => {
        if (!validId(target) || !reasons.has(reason) || typeof description !== "string" || description.length > 1000)
          throw new ModerationError("INVALID_INPUT", "Invalid report target, reason or description.");
      };
      return {
        async reportUser(actor, targetUserId, reason, description = "") {
          assertActor(actor); validateReport(targetUserId, reason, description);
          if (targetUserId.trim() === actor.userId) throw new ModerationError("INVALID_INPUT", "You cannot report yourself.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query<Row>({ text: "INSERT INTO public.social_moderation_reports(app_id,report_id,reporter_id,target_user_id,reason,description) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", values: [tx.appId,randomUUID(),actor.userId,targetUserId.trim(),reason,description.trim()] });
            if (!r.rows[0]) throw new Error("Report insert returned no row.");
            return mapReport(r.rows[0]);
          });
        },
        async reportMessage(actor, messageId, reason, description = "") {
          assertActor(actor); validateReport(messageId, reason, description);
          return options.database.transaction(appId, async tx => {
            const message = await tx.query<Row>({ text: "SELECT m.message_id,m.sender_id,m.body,m.created_at,m.conversation_id FROM public.social_messages m JOIN public.social_conversations c ON c.app_id=m.app_id AND c.conversation_id=m.conversation_id WHERE m.app_id=$1 AND m.message_id=$2 AND (c.participant_low=$3 OR c.participant_high=$3)", values: [tx.appId,messageId.trim(),actor.userId] });
            const row = message.rows[0];
            if (!row) throw new ModerationError("NOT_FOUND", "Message was not found or is not accessible.");
            const inserted = await tx.query<Row>({ text: "INSERT INTO public.social_moderation_reports(app_id,report_id,reporter_id,message_id,reason,description) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", values: [tx.appId,randomUUID(),actor.userId,messageId.trim(),reason,description.trim()] });
            if (!inserted.rows[0]) throw new Error("Report insert returned no row.");
            const contextRows = await tx.query<Row>({ text: "SELECT message_id,sender_id,body,created_at FROM public.social_messages WHERE app_id=$1 AND conversation_id=$2 ORDER BY created_at DESC,message_id DESC LIMIT 5", values: [tx.appId,row.conversation_id] });
            await tx.query({ text: "INSERT INTO public.social_moderation_evidence(app_id,report_id,message_id,sender_id,message_body,message_created_at,context_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)", values: [tx.appId,inserted.rows[0].report_id,row.message_id,row.sender_id,row.body,row.created_at,JSON.stringify(contextRows.rows)] });
            return mapReport(inserted.rows[0]);
          });
        },
        async myReports(actor, limit = 50) {
          assertActor(actor); if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ModerationError("INVALID_INPUT", "limit must be 1..100.");
          return options.database.transaction(appId, async tx => { const r = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_reports WHERE app_id=$1 AND reporter_id=$2 ORDER BY created_at DESC,report_id DESC LIMIT $3", values: [tx.appId,actor.userId,limit] }); return Object.freeze(r.rows.map(mapReport)); }, { readOnly: true });
        },
        async queue(actor, limit = 50) {
          assertActor(actor); await reviewer(actor,"reports.review");
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ModerationError("INVALID_INPUT", "limit must be 1..100.");
          return options.database.transaction(appId, async tx => { const r = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_reports WHERE app_id=$1 AND status IN ('open','reviewing') ORDER BY created_at,report_id LIMIT $2", values: [tx.appId,limit] }); return Object.freeze(r.rows.map(mapReport)); }, { readOnly: true });
        },
        async evidence(actor, reportId) {
          assertActor(actor); await reviewer(actor,"reports.review");
          if (!validId(reportId)) throw new ModerationError("INVALID_INPUT", "reportId is invalid.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_evidence WHERE app_id=$1 AND report_id=$2", values: [tx.appId,reportId.trim()] });
            const row = r.rows[0]; if (!row) return null;
            return Object.freeze({ reportId: String(row.report_id), messageId: String(row.message_id), senderId: String(row.sender_id), body: String(row.message_body), createdAt: date(row.message_created_at), context: Object.freeze((row.context_snapshot as Row[]) ?? []) });
          }, { readOnly: true });
        },
        async review(actor, reportId, status, resolutionCode) {
          assertActor(actor); await reviewer(actor,"reports.review");
          if (!validId(reportId) || !["reviewing","resolved","dismissed"].includes(status) || (status !== "reviewing" && (!resolutionCode || !/^[a-z][a-z0-9_.-]{1,31}$/.test(resolutionCode)))) throw new ModerationError("INVALID_INPUT", "Invalid report review.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query<Row>({ text: "UPDATE public.social_moderation_reports SET status=$3,reviewer_id=$4,resolution_code=$5,updated_at=now() WHERE app_id=$1 AND report_id=$2 AND status IN ('open','reviewing') RETURNING *", values: [tx.appId,reportId.trim(),status,actor.userId,resolutionCode ?? null] });
            if (!r.rows[0]) throw new ModerationError("NOT_FOUND", "Open report was not found.");
            return mapReport(r.rows[0]);
          });
        },
        async executeAction(actor, input) {
          assertActor(actor); await reviewer(actor,"moderation.actions.execute");
          const message = input?.messageId ?? null; const expiry = input?.expiresAt ?? null;
          if (!actions.has(input.type) || (input.type === "remove_message" ? !validId(message) : (!validId(input.targetUserId) || message !== null)) ||
            !/^[a-z][a-z0-9_.-]{1,31}$/.test(input.reasonCode) || (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 500)) ||
            (["restrict_messaging","suspend_account"].includes(input.type) && (!(expiry instanceof Date) || !Number.isFinite(expiry.getTime()) || expiry <= new Date())) ||
            (!["restrict_messaging","suspend_account"].includes(input.type) && expiry !== null))
            throw new ModerationError("INVALID_INPUT", "Invalid moderation action.");
          return options.database.transaction(appId, async tx => {
            const actionId = randomUUID();
            let target = input.targetUserId?.trim() ?? "";
            if (message) {
              const m = await tx.query<Row>({ text: "SELECT sender_id FROM public.social_messages WHERE app_id=$1 AND message_id=$2 FOR UPDATE", values: [tx.appId,message] });
              if (!m.rows[0]) throw new ModerationError("NOT_FOUND", "Message was not found.");
              target = String(m.rows[0].sender_id);
            }
            const r = await tx.query<Row>({ text: "INSERT INTO public.social_moderation_actions(app_id,action_id,actor_id,target_user_id,message_id,action_type,reason_code,note,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *", values: [tx.appId,actionId,actor.userId,target,message,input.type,input.reasonCode,input.note?.trim() ?? "",expiry] });
            if (!r.rows[0]) throw new Error("Action insert returned no row.");
            if (input.type === "remove_message") await tx.query({ text: "UPDATE public.social_messages SET moderation_removed_at=now(),moderation_action_id=$3 WHERE app_id=$1 AND message_id=$2", values: [tx.appId,message,actionId] });
            if (["restrict_messaging","suspend_account","ban_account"].includes(input.type)) await tx.query({ text: "INSERT INTO public.social_moderation_restrictions(app_id,action_id,target_user_id,restriction_type,expires_at) VALUES($1,$2,$3,$4,$5)", values: [tx.appId,actionId,target,input.type === "restrict_messaging" ? "messaging" : "account",expiry] });
            return mapAction(r.rows[0]);
          });
        },
        async revokeAction(actor, actionId, reasonCode) {
          assertActor(actor); await reviewer(actor,"moderation.actions.execute");
          if (!validId(actionId) || !/^[a-z][a-z0-9_.-]{1,31}$/.test(reasonCode)) throw new ModerationError("INVALID_INPUT", "Invalid action reversal.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query({ text: "UPDATE public.social_moderation_actions SET revoked_at=now(),revoked_by=$3,revoke_reason_code=$4 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL AND action_type<>'remove_message'", values: [tx.appId,actionId.trim(),actor.userId,reasonCode] });
            if (r.rowCount) await tx.query({ text: "UPDATE public.social_moderation_restrictions SET revoked_at=now() WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL", values: [tx.appId,actionId.trim()] });
            return r.rowCount === 1;
          });
        },
        async appeal(actor, actionId, statement) {
          assertActor(actor);
          if (!validId(actionId) || typeof statement !== "string" || statement.trim().length < 10 || statement.length > 2000) throw new ModerationError("INVALID_INPUT", "Appeal statement must contain 10..2000 characters.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query<Row>({ text: "INSERT INTO public.social_moderation_appeals(app_id,appeal_id,action_id,appellant_id,statement) SELECT $1,$2,a.action_id,$4,$5 FROM public.social_moderation_actions a WHERE a.app_id=$1 AND a.action_id=$3 AND a.target_user_id=$4 AND a.action_type<>'remove_message' AND a.revoked_at IS NULL RETURNING *", values: [tx.appId,randomUUID(),actionId.trim(),actor.userId,statement.trim()] });
            if (!r.rows[0]) throw new ModerationError("NOT_FOUND", "Action cannot be appealed.");
            return mapAppeal(r.rows[0]);
          });
        },
        async myAppeals(actor) {
          assertActor(actor);
          return options.database.transaction(appId, async tx => { const r = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_appeals WHERE app_id=$1 AND appellant_id=$2 ORDER BY created_at DESC,appeal_id DESC", values: [tx.appId,actor.userId] }); return Object.freeze(r.rows.map(mapAppeal)); }, { readOnly: true });
        },
        async withdrawAppeal(actor, appealId) {
          assertActor(actor);
          if (!validId(appealId)) throw new ModerationError("INVALID_INPUT", "appealId is invalid.");
          return options.database.transaction(appId, async tx => {
            const r = await tx.query({ text: "UPDATE public.social_moderation_appeals SET status='withdrawn',decided_at=now() WHERE app_id=$1 AND appeal_id=$2 AND appellant_id=$3 AND status='pending'", values: [tx.appId,appealId.trim(),actor.userId] });
            return r.rowCount === 1;
          });
        },
        async appealQueue(actor, limit = 50) {
          assertActor(actor); await reviewer(actor,"moderation.appeals.review");
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ModerationError("INVALID_INPUT", "limit must be 1..100.");
          return options.database.transaction(appId, async tx => { const r = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_appeals WHERE app_id=$1 AND status='pending' ORDER BY created_at,appeal_id LIMIT $2", values: [tx.appId,limit] }); return Object.freeze(r.rows.map(mapAppeal)); }, { readOnly: true });
        },
        async decideAppeal(actor, appealId, decision, note = "") {
          assertActor(actor); await reviewer(actor,"moderation.appeals.review");
          if (!validId(appealId) || !["upheld","overturned"].includes(decision) || typeof note !== "string" || note.length > 1000) throw new ModerationError("INVALID_INPUT", "Invalid appeal decision.");
          return options.database.transaction(appId, async tx => {
            const found = await tx.query<Row>({ text: "SELECT * FROM public.social_moderation_appeals WHERE app_id=$1 AND appeal_id=$2 AND status='pending' FOR UPDATE", values: [tx.appId,appealId.trim()] });
            const appeal = found.rows[0]; if (!appeal) throw new ModerationError("NOT_FOUND", "Pending appeal was not found.");
            if (decision === "overturned") {
              await tx.query({ text: "UPDATE public.social_moderation_actions SET revoked_at=now(),revoked_by=$3,revoke_reason_code='appeal_overturned' WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL", values: [tx.appId,appeal.action_id,actor.userId] });
              await tx.query({ text: "UPDATE public.social_moderation_restrictions SET revoked_at=now() WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL", values: [tx.appId,appeal.action_id] });
            }
            const r = await tx.query<Row>({ text: "UPDATE public.social_moderation_appeals SET status=$3,reviewer_id=$4,decision_note=$5,decided_at=now() WHERE app_id=$1 AND appeal_id=$2 RETURNING *", values: [tx.appId,appealId.trim(),decision,actor.userId,note.trim()] });
            if (!r.rows[0]) throw new Error("Appeal decision returned no row.");
            return mapAppeal(r.rows[0]);
          });
        },
      };
    },
  };
}
