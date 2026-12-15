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
export interface ModerationPort {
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
