import test from "node:test";
import assert from "node:assert/strict";
import { AuthenticationService } from "../src/authentication/authentication.service.js";
import type { AppId, AppUserId, IdentityId, VerifiedExternalIdentity } from "../src/identity/identity.types.js";

test("authentication verifies provider identity, provisions one app account and creates a session",async()=>{
 const appId="auth-app" as AppId;
 const identity:VerifiedExternalIdentity={provider:"google",issuer:"https://accounts.google.com",subject:"provider-subject",verifiedAt:new Date()};
 let attached:AppUserId|null=null;
 let sessionAccount:AppUserId|null=null;
 const repository={
  async attachAtomically(){},
  async resolveOrCreateAccountAtomically(input:{appUserId:AppUserId}){attached=input.appUserId;return {appUserId:input.appUserId,created:true};},
  async findByProviderIdentity(){return null;},async listForAccount(){return [];},async detachAtomically(){return false;},
 };
 const credentials={async verify(){return identity;}};
 const sessions={async createSession(input:{appId:AppId;appUserId:AppUserId}){sessionAccount=input.appUserId;return {
  sessionId:"session",accessToken:"access",refreshToken:"refresh",
  accessExpiresAt:new Date(Date.now()+60_000),refreshExpiresAt:new Date(Date.now()+3_600_000),
 };}};
 const service=new AuthenticationService(credentials as never,
  new (await import("../src/external-identity/index.js")).ExternalIdentityRegistryService(repository,{generate:()=>"identity" as IdentityId}) ,
  sessions as never,{generate:()=>"new-account" as AppUserId});
 const result=await service.authenticate({appId,provider:"google",token:"signed-token",expectedNonce:"a-long-enough-one-time-nonce"});
 assert.equal(result.appUserId,"new-account");
 assert.equal(result.accountCreated,true);
 assert.equal(attached,"new-account");
 assert.equal(sessionAccount,"new-account");
});
