import type { AppId, AppUserId } from "../identity/identity.types.js";

export type ModerationReportReason = "harassment" | "spam" | "hate" | "impersonation" | "inappropriate_content" | "threats" | "other";
export type ModerationReportStatus = "open" | "reviewing" | "resolved" | "dismissed";
export interface ModerationReport {
  readonly reportId: string; readonly appId: AppId; readonly reporterId: AppUserId;
  readonly targetUserId: AppUserId | null; readonly messageId: string | null;
  readonly reason: ModerationReportReason; readonly description: string;
  readonly status: ModerationReportStatus; readonly reviewerId: AppUserId | null;
  readonly resolutionCode: string | null; readonly resolutionNote: string | null;
  readonly createdAt: Date; readonly updatedAt: Date; readonly reviewedAt: Date | null;
}
export interface ModerationEvidence { readonly reportId: string; readonly message: { readonly messageId: string; readonly conversationId: string; readonly senderId: AppUserId; readonly body: string; readonly createdAt: Date }; readonly context: readonly { readonly messageId: string; readonly senderId: AppUserId; readonly body: string; readonly createdAt: Date }[]; }

export type ModerationActionType = "warn" | "remove_message" | "restrict_messaging" | "suspend_account" | "ban_account";
export interface ModerationAction {
  readonly actionId: string; readonly appId: AppId; readonly actorId: AppUserId;
  readonly targetUserId: AppUserId | null; readonly messageId: string | null;
  readonly type: ModerationActionType; readonly reasonCode: string; readonly note: string;
  readonly createdAt: Date; readonly expiresAt: Date | null; readonly revokedAt: Date | null;
}
export interface ModerationActionPort {
  executeAction(input: { appId: AppId; actorId: AppUserId; targetUserId: AppUserId | null; messageId: string | null;
    type: ModerationActionType; reasonCode: string; note: string; expiresAt: Date | null; now: Date }): Promise<ModerationAction>;
  revokeAction(input: { appId: AppId; actorId: AppUserId; actionId: string; reasonCode: string; now: Date }): Promise<boolean>;
  listActions(input: { appId: AppId; targetUserId: AppUserId; limit: number; offset: number }): Promise<readonly ModerationAction[]>;
  expireRestrictions(input: { now: Date; limit: number }): Promise<number>;
}

export interface ModerationPort extends ModerationActionPort, ModerationAppealPort {
  createReport(input: { appId: AppId; reporterId: AppUserId; targetUserId: AppUserId | null; messageId: string | null; reason: ModerationReportReason; description: string; now: Date }): Promise<ModerationReport>;
  listOwnReports(input: { appId: AppId; reporterId: AppUserId; limit: number; offset: number }): Promise<readonly ModerationReport[]>;
  listQueue(input: { appId: AppId; reviewerId: AppUserId; status: "open" | "reviewing"; limit: number; offset: number }): Promise<readonly ModerationReport[]>;
  getEvidence(input: { appId: AppId; reportId: string }): Promise<ModerationEvidence | null>;
  reviewReport(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode: string | null; resolutionNote: string | null; now: Date }): Promise<ModerationReport>;
}
export class InvalidModerationInputError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidModerationInputError"; }
}
export class ModerationPermissionError extends Error {
  constructor(message = "Permission denied.") { super(message); this.name = "ModerationPermissionError"; }
}


export type ModerationAppealStatus = "pending" | "upheld" | "overturned" | "withdrawn";
export interface ModerationAppeal {
  readonly appealId: string; readonly appId: AppId; readonly actionId: string;
  readonly appellantId: AppUserId; readonly statement: string; readonly status: ModerationAppealStatus;
  readonly reviewerId: AppUserId | null; readonly decisionNote: string | null;
  readonly createdAt: Date; readonly updatedAt: Date; readonly decidedAt: Date | null;
}
export interface ModerationAppealPort {
  createAppeal(input: {appId:AppId;actionId:string;appellantId:AppUserId;statement:string;now:Date}): Promise<ModerationAppeal>;
  listOwnAppeals(input: {appId:AppId;appellantId:AppUserId;limit:number;offset:number}): Promise<readonly ModerationAppeal[]>;
  listAppealQueue(input: {appId:AppId;reviewerId:AppUserId;limit:number;offset:number}): Promise<readonly ModerationAppeal[]>;
  decideAppeal(input: {appId:AppId;appealId:string;reviewerId:AppUserId;decision:"upheld"|"overturned";decisionNote:string;now:Date}): Promise<ModerationAppeal>;
  withdrawAppeal(input: {appId:AppId;appealId:string;appellantId:AppUserId;now:Date}): Promise<boolean>;
}
