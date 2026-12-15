import test from "node:test";
import assert from "node:assert/strict";
import { ModerationService, InvalidModerationInputError, ModerationPermissionError } from "../src/moderation/index.js";
import type { ModerationPort } from "../src/moderation/index.js";
import type { AuthorizationService } from "../src/authorization/authorization.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
const appId="moderation-app" as AppId, reporter="reporter" as AppUserId, moderator="moderator" as AppUserId;
const now=new Date("2026-01-01T00:00:00Z");
function fixture(allowed=true) {
 const calls:string[]=[];
 const port:ModerationPort={
  async createReport(input){calls.push("create");return {...input,reportId:"r1",status:"open",reviewerId:null,resolutionCode:null,resolutionNote:null,createdAt:input.now,updatedAt:input.now,reviewedAt:null};},
  async listOwnReports(){calls.push("own");return [];}, async listQueue(){calls.push("queue");return [];},
  async getEvidence(){calls.push("evidence");return null;},
  async reviewReport(input){calls.push("review");return {...input,reporterId:reporter,targetUserId:null,messageId:"m1",reason:"spam",description:"",status:input.status,createdAt:now,updatedAt:input.now,reviewedAt:input.now};}
 };
 const auth={authorize:async()=>allowed} as unknown as AuthorizationService;
 return {service:new ModerationService(port,auth,{now:()=>now}),calls};
}
test("moderation accepts exactly one target and creates a report",async()=>{
 const {service,calls}=fixture();
 const report=await service.report({appId,reporterId:reporter,messageId:"m1",reason:"spam"});
 assert.equal(report.status,"open"); assert.deepEqual(calls,["create"]);
});
test("moderation rejects ambiguous targets and unauthorized review",async()=>{
 const {service}=fixture(false);
 await assert.rejects(service.report({appId,reporterId:reporter,reason:"spam"}),InvalidModerationInputError);
 await assert.rejects(service.queue({appId,reviewerId:moderator}),ModerationPermissionError);
});
