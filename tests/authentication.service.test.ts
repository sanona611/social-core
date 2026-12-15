import test from "node:test";
import assert from "node:assert/strict";
import { AuthenticationService } from "../src/authentication/authentication.service.js";
import type { AppId, AppUserId, IdentityId, VerifiedExternalIdentity } from "../src/identity/identity.types.js";

const allowCapabilities = { async assertEnabled(_appId: AppId, capability: string) { assert.equal(capability, "identity"); }, async isEnabled() { return true; } };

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
 const sessions={async createSessionForIdentity(input:{proposedAppUserId:AppUserId}){sessionAccount=input.proposedAppUserId;return { appUserId: input.proposedAppUserId, accountCreated: true, session: {
  sessionId:"session",accessToken:"access",refreshToken:"refresh",
  accessExpiresAt:new Date(Date.now()+60_000),refreshExpiresAt:new Date(Date.now()+3_600_000),
 }};}};
 const service=new AuthenticationService(credentials as never,
  new (await import("../src/external-identity/index.js")).ExternalIdentityRegistryService(repository,{generate:()=>"identity" as IdentityId}) ,
  sessions as never,{generate:()=>"new-account" as AppUserId},allowCapabilities, { async assertActive() {} });
 const result=await service.authenticate({appId,provider:"google",token:"signed-token",expectedNonce:"a-long-enough-one-time-nonce"});
 assert.equal(result.appUserId,"new-account");
 assert.equal(result.accountCreated,true);
 assert.equal(attached,null);
 assert.equal(sessionAccount,"new-account");
});

test("authentication denies disabled identity before provider verification", async () => {
 let verified = false;
 const denied = { async assertEnabled() { throw Object.assign(new Error("disabled"), { code: "APP_CAPABILITY_DISABLED" }); }, async isEnabled() { return false; } };
 const service = new AuthenticationService(
  { async verify() { verified = true; throw new Error("must not run"); } } as never,
  {} as never, {} as never, { generate: () => "unused" as AppUserId }, denied,
  { async assertActive() {} },
 );
 await assert.rejects(() => service.authenticate({ appId: "disabled-app" as AppId, provider: "google", token: "token", expectedNonce: "nonce" }), { code: "APP_CAPABILITY_DISABLED" });
 assert.equal(verified, false);
});

test("Telegram authentication consumes initData once and creates a session for the Telegram account",async()=>{
 const appId="telegram-auth-app" as AppId;
 const identity={provider:"telegram" as const,issuer:"https://telegram.org",subject:"123456789",verifiedAt:new Date()};
 let resolvedUser:AppUserId|null=null;
 let sessionUser:AppUserId|null=null;
 const repository={
  async attachAtomically(){},
  async resolveOrCreateAccountAtomically(input:{appUserId:AppUserId}){resolvedUser=input.appUserId;return {appUserId:input.appUserId,created:false};},
  async findByProviderIdentity(){return null;},async listForAccount(){return [];},async detachAtomically(){return false;},
 };
 const sessions={async createSessionForIdentity(input:{proposedAppUserId:AppUserId}){sessionUser=input.proposedAppUserId;return { appUserId: "existing-account" as AppUserId, accountCreated: false, session: {
  sessionId:"telegram-session",accessToken:"access",refreshToken:"refresh",
  accessExpiresAt:new Date(Date.now()+60_000),refreshExpiresAt:new Date(Date.now()+3_600_000),
 }};}};
 const service=new AuthenticationService({async verify(){return identity;}} as never,
  new (await import("../src/external-identity/index.js")).ExternalIdentityRegistryService(repository,{generate:()=>"telegram-identity" as IdentityId}),
  sessions as never,{generate:()=>"existing-account" as AppUserId},allowCapabilities, { async assertActive() {} });
 const verifier={async verifyOnce(initData:string){assert.equal(initData,"raw-init-data");return {subject:"123456789",user:{id:123456789},authDate:identity.verifiedAt};}};
 const result=await service.authenticateTelegram({appId,initData:"raw-init-data",verifier:verifier as never,replayStore:{} as never});
 assert.equal(result.appUserId,"existing-account");
 assert.equal(result.accountCreated,false);
 assert.equal(resolvedUser,null);
 assert.equal(sessionUser,"existing-account");
});

test("authentication blocks suspended apps before provider verification", async () => {
 let verified = false;
 const suspended = { async assertActive() { throw Object.assign(new Error("suspended"), { code: "APP_SUSPENDED" }); } };
 const service = new AuthenticationService({ async verify() { verified = true; throw new Error("unexpected"); } } as never, {} as never, {} as never, { generate: () => "unused" as AppUserId }, allowCapabilities, suspended);
 await assert.rejects(() => service.authenticate({ appId: "suspended" as AppId, provider: "google", token: "token", expectedNonce: "nonce" }), { code: "APP_SUSPENDED" });
 assert.equal(verified, false);
});
