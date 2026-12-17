import { randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AuthorizationService } from "../authorization/authorization.service.js";
import type { ModerationPort, ModerationReport, ModerationReportReason, ModerationEvidence, ModerationAction, ModerationActionType, ModerationAppeal } from "./moderation.types.js";
import { InvalidModerationInputError, ModerationPermissionError } from "./moderation.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";

export interface ModerationServiceOptions { readonly now?: () => Date; readonly maxPageSize?: number; readonly capabilities: AppCapabilityChecker; }
const REASONS = new Set<ModerationReportReason>(["harassment","spam","hate","impersonation","inappropriate_content","threats","other"]);
export class ModerationService {
  private readonly now: () => Date;
  private readonly maxPageSize: number;
  private readonly capabilities: AppCapabilityChecker;
  constructor(private readonly port: ModerationPort, private readonly authorization: AuthorizationService,
    options: ModerationServiceOptions) {
    this.now = options.now ?? (() => new Date()); this.maxPageSize = options.maxPageSize ?? 100;
    if (!Number.isSafeInteger(this.maxPageSize) || this.maxPageSize < 1) throw new TypeError("ModerationService maxPageSize must be a positive safe integer.");
    if (!options.capabilities) throw new TypeError("ModerationService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
  }
  async report(input: { appId: AppId; reporterId: AppUserId; targetUserId?: AppUserId | null; messageId?: string | null; reason: ModerationReportReason; description?: string }): Promise<ModerationReport> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    const targetUserId = input.targetUserId ?? null, messageId = input.messageId ?? null;
    if (!input.appId || !input.reporterId || (!!targetUserId === !!messageId) || (targetUserId === input.reporterId) ||
      !REASONS.has(input.reason) || (input.description !== undefined && (typeof input.description !== "string" || input.description.length > 1000))) {
      throw new InvalidModerationInputError("A report must target exactly one other account or message and include a valid reason.");
    }
    return this.port.createReport({ appId:input.appId, reporterId:input.reporterId, targetUserId, messageId,
      reason:input.reason, description:(input.description ?? "").trim(), now:this.now() });
  }
  async myReports(input: { appId: AppId; reporterId: AppUserId; limit?: number; offset?: number }): Promise<readonly ModerationReport[]> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    this.validatePage(input.appId,input.reporterId,input.limit,input.offset);
    return this.port.listOwnReports({ ...input, limit:input.limit ?? 50, offset:input.offset ?? 0 });
  }
  async queue(input: { appId: AppId; reviewerId: AppUserId; status?: "open" | "reviewing"; limit?: number; offset?: number }): Promise<readonly ModerationReport[]> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    this.validatePage(input.appId,input.reviewerId,input.limit,input.offset);
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    return this.port.listQueue({ appId:input.appId, reviewerId:input.reviewerId, status:input.status ?? "open", limit:input.limit ?? 50, offset:input.offset ?? 0 });
  }
  async evidence(input: { appId: AppId; reportId: string; reviewerId: AppUserId }): Promise<ModerationEvidence | null> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if (!input.appId || !input.reportId?.trim() || !input.reviewerId) throw new InvalidModerationInputError("Invalid evidence request.");
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    return this.port.getEvidence({ appId:input.appId, reportId:input.reportId });
  }
  async review(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode?: string | null; resolutionNote?: string | null }): Promise<ModerationReport> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if (!input.appId || !input.reportId?.trim() || !input.reviewerId ||
      !["reviewing","resolved","dismissed"].includes(input.status) ||
      (input.resolutionCode != null && !/^[a-z][a-z0-9_.-]{1,31}$/.test(input.resolutionCode)) ||
      (input.resolutionNote != null && (typeof input.resolutionNote !== "string" || input.resolutionNote.length > 500))) throw new InvalidModerationInputError("Invalid report review input.");
    if (!await this.authorization.authorize({ appId:input.appId, appUserId:input.reviewerId, permission:"reports.review" })) throw new ModerationPermissionError();
    if (input.status !== "reviewing" && !input.resolutionCode) throw new InvalidModerationInputError("A resolutionCode is required when closing a report.");
    return this.port.reviewReport({ ...input, resolutionCode:input.resolutionCode ?? null,
      resolutionNote:input.resolutionNote?.trim() ?? null, now:this.now() });
  }

  async act(input: { appId: AppId; actorId: AppUserId; targetUserId?: AppUserId | null; messageId?: string | null;
    type: ModerationActionType; reasonCode: string; note?: string; expiresAt?: Date | null }): Promise<ModerationAction> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    const targetUserId = input.targetUserId ?? null, messageId = input.messageId ?? null;
    const userAction = ["warn","restrict_messaging","suspend_account","ban_account"].includes(input.type);
    const messageAction = input.type === "remove_message";
    const expiresAt = input.expiresAt ?? null;
    if (!input.appId || !input.actorId || !["warn","remove_message","restrict_messaging","suspend_account","ban_account"].includes(input.type) ||
      (userAction && (!targetUserId || messageId !== null)) || (messageAction && (!messageId || targetUserId !== null)) ||
      !/^[a-z][a-z0-9_.-]{1,31}$/.test(input.reasonCode) ||
      (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 500)) ||
      (["restrict_messaging","suspend_account"].includes(input.type) && (!expiresAt || !Number.isFinite(expiresAt.getTime()) || expiresAt <= this.now())) ||
      (["warn","remove_message","ban_account"].includes(input.type) && expiresAt !== null)) {
      throw new InvalidModerationInputError("Invalid moderation action input.");
    }
    if (!await this.authorization.authorize({appId:input.appId,appUserId:input.actorId,permission:"moderation.actions.execute"})) throw new ModerationPermissionError();
    return this.port.executeAction({appId:input.appId,actorId:input.actorId,targetUserId,messageId,type:input.type,
      reasonCode:input.reasonCode,note:input.note?.trim() ?? "",expiresAt,now:this.now()});
  }
  async revokeAction(input: { appId: AppId; actorId: AppUserId; actionId: string; reasonCode: string }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if (!input.appId || !input.actorId || !input.actionId?.trim() || !/^[a-z][a-z0-9_.-]{1,31}$/.test(input.reasonCode))
      throw new InvalidModerationInputError("Invalid moderation action reversal.");
    if (!await this.authorization.authorize({appId:input.appId,appUserId:input.actorId,permission:"moderation.actions.execute"})) throw new ModerationPermissionError();
    return this.port.revokeAction({...input,now:this.now()});
  }
  async actions(input: { appId: AppId; actorId: AppUserId; targetUserId: AppUserId; limit?: number; offset?: number }): Promise<readonly ModerationAction[]> {
    await this.capabilities.assertEnabled(input.appId, "moderation");
    this.validatePage(input.appId,input.actorId,input.limit,input.offset);
    if (!input.targetUserId) throw new InvalidModerationInputError("A target account is required.");
    if (!await this.authorization.authorize({appId:input.appId,appUserId:input.actorId,permission:"moderation.actions.execute"})) throw new ModerationPermissionError();
    return this.port.listActions({appId:input.appId,targetUserId:input.targetUserId,limit:input.limit??50,offset:input.offset??0});
  }

  async appeal(input:{appId:AppId;actionId:string;appellantId:AppUserId;statement:string}):Promise<ModerationAppeal>{
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if(!input.appId || !input.actionId?.trim() || !input.appellantId || typeof input.statement!=="string" ||
      input.statement.trim().length<10 || input.statement.length>2000)
      throw new InvalidModerationInputError("An appeal statement between 10 and 2000 characters is required.");
    return this.port.createAppeal({...input,statement:input.statement.trim(),now:this.now()});
  }
  async myAppeals(input:{appId:AppId;appellantId:AppUserId;limit?:number;offset?:number}):Promise<readonly ModerationAppeal[]>{
    await this.capabilities.assertEnabled(input.appId, "moderation");
    this.validatePage(input.appId,input.appellantId,input.limit,input.offset);
    return this.port.listOwnAppeals({appId:input.appId,appellantId:input.appellantId,limit:input.limit??50,offset:input.offset??0});
  }
  async appealQueue(input:{appId:AppId;reviewerId:AppUserId;limit?:number;offset?:number}):Promise<readonly ModerationAppeal[]>{
    await this.capabilities.assertEnabled(input.appId, "moderation");
    this.validatePage(input.appId,input.reviewerId,input.limit,input.offset);
    if(!await this.authorization.authorize({appId:input.appId,appUserId:input.reviewerId,permission:"moderation.appeals.review"}))
      throw new ModerationPermissionError();
    return this.port.listAppealQueue({appId:input.appId,reviewerId:input.reviewerId,limit:input.limit??50,offset:input.offset??0});
  }
  async decideAppeal(input:{appId:AppId;appealId:string;reviewerId:AppUserId;decision:"upheld"|"overturned";decisionNote?:string}):Promise<ModerationAppeal>{
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if(!input.appId || !input.appealId?.trim() || !input.reviewerId || !["upheld","overturned"].includes(input.decision) ||
      (input.decisionNote!==undefined && (typeof input.decisionNote!=="string" || input.decisionNote.length>1000)))
      throw new InvalidModerationInputError("Invalid appeal decision.");
    if(!await this.authorization.authorize({appId:input.appId,appUserId:input.reviewerId,permission:"moderation.appeals.review"}))
      throw new ModerationPermissionError();
    return this.port.decideAppeal({...input,decisionNote:input.decisionNote?.trim()??"",now:this.now()});
  }
  async withdrawAppeal(input:{appId:AppId;appealId:string;appellantId:AppUserId}):Promise<boolean>{
    await this.capabilities.assertEnabled(input.appId, "moderation");
    if(!input.appId || !input.appealId?.trim() || !input.appellantId) throw new InvalidModerationInputError("Invalid appeal withdrawal.");
    return this.port.withdrawAppeal({...input,now:this.now()});
  }

  private validatePage(appId: AppId, userId: AppUserId, limit?: number, offset?: number): void {
    if (!appId || !userId || (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > this.maxPageSize)) ||
      (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))) throw new InvalidModerationInputError("Invalid pagination input.");
  }
}
export function createModerationReportId(): string { return randomUUID(); }
