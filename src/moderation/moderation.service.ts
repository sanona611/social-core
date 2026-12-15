import { randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AuthorizationService } from "../authorization/authorization.service.js";
import type { ModerationPort, ModerationReport, ModerationReportReason, ModerationEvidence } from "./moderation.types.js";
import { InvalidModerationInputError, ModerationPermissionError } from "./moderation.types.js";

export interface ModerationServiceOptions { readonly now?: () => Date; readonly maxPageSize?: number; }
const REASONS = new Set<ModerationReportReason>(["harassment","spam","hate","impersonation","inappropriate_content","threats","other"]);
export class ModerationService {
  private readonly now: () => Date;
  private readonly maxPageSize: number;
  constructor(private readonly port: ModerationPort, private readonly authorization: AuthorizationService,
    options: ModerationServiceOptions = {}) {
    this.now = options.now ?? (() => new Date()); this.maxPageSize = options.maxPageSize ?? 100;
  }
  async report(input: { appId: AppId; reporterId: AppUserId; targetUserId?: AppUserId | null; messageId?: string | null; reason: ModerationReportReason; description?: string }): Promise<ModerationReport> {
    const targetUserId = input.targetUserId ?? null, messageId = input.messageId ?? null;
    if (!input.appId || !input.reporterId || (!!targetUserId === !!messageId) || (targetUserId === input.reporterId) ||
      !REASONS.has(input.reason) || (input.description !== undefined && (typeof input.description !== "string" || input.description.length > 1000))) {
      throw new InvalidModerationInputError("A report must target exactly one other account or message and include a valid reason.");
    }
    return this.port.createReport({ appId:input.appId, reporterId:input.reporterId, targetUserId, messageId,
      reason:input.reason, description:(input.description ?? "").trim(), now:this.now() });
  }
  async myReports(input: { appId: AppId; reporterId: AppUserId; limit?: number; offset?: number }): Promise<readonly ModerationReport[]> {
    this.validatePage(input.appId,input.reporterId,input.limit,input.offset);
    return this.port.listOwnReports({ ...input, limit:input.limit ?? 50, offset:input.offset ?? 0 });
  }
  async queue(input: { appId: AppId; reviewerId: AppUserId; status?: "open" | "reviewing"; limit?: number; offset?: number }): Promise<readonly ModerationReport[]> {
    this.validatePage(input.appId,input.reviewerId,input.limit,input.offset);
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    return this.port.listQueue({ appId:input.appId, reviewerId:input.reviewerId, status:input.status ?? "open", limit:input.limit ?? 50, offset:input.offset ?? 0 });
  }
  async evidence(input: { appId: AppId; reportId: string; reviewerId: AppUserId }): Promise<ModerationEvidence | null> {
    if (!input.appId || !input.reportId?.trim() || !input.reviewerId) throw new InvalidModerationInputError("Invalid evidence request.");
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    return this.port.getEvidence({ appId:input.appId, reportId:input.reportId });
  }
  async review(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode?: string | null; resolutionNote?: string | null }): Promise<ModerationReport> {
    if (!input.appId || !input.reportId?.trim() || !input.reviewerId ||
      !["reviewing","resolved","dismissed"].includes(input.status) ||
      (input.resolutionCode != null && !/^[a-z][a-z0-9_.-]{1,31}$/.test(input.resolutionCode)) ||
      (input.resolutionNote != null && (typeof input.resolutionNote !== "string" || input.resolutionNote.length > 500))) throw new InvalidModerationInputError("Invalid report review input.");
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    if (input.status !== "reviewing" && !input.resolutionCode) throw new InvalidModerationInputError("A resolutionCode is required when closing a report.");
    return this.port.reviewReport({ ...input, resolutionCode:input.resolutionCode ?? null,
      resolutionNote:input.resolutionNote?.trim() ?? null, now:this.now() });
  }
  private validatePage(appId: AppId, userId: AppUserId, limit?: number, offset?: number): void {
    if (!appId || !userId || (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > this.maxPageSize)) ||
      (offset !== undefined && (!Number.isInteger(offset) || offset < 0))) throw new InvalidModerationInputError("Invalid pagination input.");
  }
}
export function createModerationReportId(): string { return randomUUID(); }
