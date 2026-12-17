import test from "node:test";
import assert from "node:assert/strict";
import { ModerationService, InvalidModerationInputError, ModerationPermissionError } from "../src/moderation/index.js";
import type { ModerationPort } from "../src/moderation/index.js";
import type { AuthorizationService } from "../src/authorization/authorization.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";
const appId="moderation-app" as AppId, reporter="reporter" as AppUserId, moderator="moderator" as AppUserId;
const now=new Date("2026-01-01T00:00:00Z");
function fixture(allowed=true) {
 const calls:string[]=[];
 const port:ModerationPort={
  async createReport(input){calls.push("create");return {...input,reportId:"r1",status:"open",reviewerId:null,resolutionCode:null,resolutionNote:null,createdAt:input.now,updatedAt:input.now,reviewedAt:null};},
  async listOwnReports(){calls.push("own");return [];}, async listQueue(){calls.push("queue");return [];},
  async getEvidence(){calls.push("evidence");return null;},
  async reviewReport(input){calls.push("review");return {...input,reporterId:reporter,targetUserId:null,messageId:"m1",reason:"spam",description:"",status:input.status,createdAt:now,updatedAt:input.now,reviewedAt:input.now};},
  async executeAction(input){calls.push("act");return {...input,actionId:"a1",createdAt:input.now,revokedAt:null};},
  async revokeAction(){calls.push("revoke");return true;}, async listActions(){calls.push("actions");return [];},
  async expireRestrictions(){calls.push("expire");return 0;},
  async createAppeal(input){calls.push("appeal");return {...input,appealId:"ap1",status:"pending" as const,reviewerId:null,decisionNote:null,createdAt:input.now,updatedAt:input.now,decidedAt:null};},
  async listOwnAppeals(){calls.push("myAppeals");return [];}, async listAppealQueue(){calls.push("appealQueue");return [];},
  async decideAppeal(input){calls.push("decideAppeal");return {...input,appealId:input.appealId,actionId:"a1",status:input.decision,appellantId:reporter,statement:"Appeal statement",createdAt:now,updatedAt:input.now,decidedAt:input.now};},
  async withdrawAppeal(){calls.push("withdrawAppeal");return true;}
 };
 const auth={authorize:async()=>allowed} as unknown as AuthorizationService;
 return {service:new ModerationService(port,auth,{now:()=>now,capabilities:allowAllCapabilities}),calls};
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
 await assert.rejects(service.myReports({appId,reporterId:reporter,offset:Number.MAX_SAFE_INTEGER+1}),InvalidModerationInputError);
 await assert.rejects(service.myReports({appId,reporterId:reporter,offset:1e30}),InvalidModerationInputError);
});

test("moderation actions require a separate permission and enforce action-specific targets and durations",async()=>{
 const {service,calls}=fixture();
 const action=await service.act({appId,actorId:moderator,targetUserId:reporter,type:"restrict_messaging",reasonCode:"repeat_spam",expiresAt:new Date("2026-01-02T00:00:00Z")});
 assert.equal(action.actionId,"a1"); assert.deepEqual(calls,["act"]);
 await assert.rejects(service.act({appId,actorId:moderator,targetUserId:reporter,type:"ban_account",reasonCode:"abuse",expiresAt:new Date("2026-01-02T00:00:00Z")}),InvalidModerationInputError);
 await assert.rejects(service.act({appId,actorId:moderator,targetUserId:reporter,type:"suspend_account",reasonCode:"abuse"}),InvalidModerationInputError);
});
test("moderation actions deny users without execute permission",async()=>{
 const {service}=fixture(false);
 await assert.rejects(service.act({appId,actorId:moderator,targetUserId:reporter,type:"warn",reasonCode:"warning"}),ModerationPermissionError);
});


test("appeals validate statements and create an appeal for the appellant",async()=>{
 const {service,calls}=fixture();
 const appeal=await service.appeal({appId,actionId:"a1",appellantId:reporter,statement:"I believe this action is incorrect."});
 assert.equal(appeal.status,"pending"); assert.deepEqual(calls,["appeal"]);
 await assert.rejects(service.appeal({appId,actionId:"a1",appellantId:reporter,statement:"short"}),InvalidModerationInputError);
});
test("appeal review requires its dedicated permission",async()=>{
 const {service,calls}=fixture(false);
 await assert.rejects(service.appealQueue({appId,reviewerId:moderator}),ModerationPermissionError);
 await assert.rejects(service.decideAppeal({appId,appealId:"ap1",reviewerId:moderator,decision:"overturned"}),ModerationPermissionError);
 assert.deepEqual(calls,[]);
});
test("appeal decisions and withdrawal are delegated with server timestamps",async()=>{
 const {service,calls}=fixture();
 const decision=await service.decideAppeal({appId,appealId:"ap1",reviewerId:moderator,decision:"overturned",decisionNote:"Evidence supports the appeal."});
 assert.equal(decision.status,"overturned");
 assert.equal(await service.withdrawAppeal({appId,appealId:"ap2",appellantId:reporter}),true);
 assert.deepEqual(calls,["decideAppeal","withdrawAppeal"]);
});


test("moderation service rejects invalid maximum page sizes", async () => {
  for (const maxPageSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => new ModerationService({} as ModerationPort, {} as AuthorizationService, { capabilities: allowAllCapabilities, maxPageSize }), TypeError);
  }
});
