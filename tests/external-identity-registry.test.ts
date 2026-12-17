import test from "node:test";
import assert from "node:assert/strict";
import { ExternalIdentityRegistryService, ExternalIdentityConflictError } from "../src/external-identity/index.js";
import type { AppId, AppUserId, IdentityId } from "../src/identity/identity.types.js";
test("external identity registry attaches, resolves, lists and detaches provider credentials", async () => {
 const appId="app" as AppId, appUserId="user" as AppUserId, verified={provider:"google",issuer:"https://accounts.google.com",subject:"sub-1",verifiedAt:new Date()};
 let stored:any=null;
 const repo={async attachAtomically(x:any){stored=x;},async resolveOrCreateAccountAtomically(x:any){return {appUserId:x.appUserId,created:true};},async findByProviderIdentity(){return stored;},async listForAccount(){return stored?[stored]:[];},async detachAtomically(){stored=null;return true;}};
 const service=new ExternalIdentityRegistryService(repo,{generate:()=>"id-1" as IdentityId});
 const record=await service.attach({appId,appUserId,identity:verified});
 assert.equal(record.appUserId,appUserId);
 assert.equal((await service.findAccount({appId,provider:"google",issuer:verified.issuer,subject:verified.subject}))?.id,record.id);
 assert.equal((await service.listForAccount({appId,appUserId})).length,1);
 assert.equal(await service.detach({appId,appUserId,identityId:record.id}),true);
});
test("external identity registry maps unique collisions to a domain conflict",async()=>{
 const repo={async attachAtomically(){throw Object.assign(new Error("duplicate"),{code:"23505"});},async resolveOrCreateAccountAtomically(){throw Object.assign(new Error("duplicate"),{code:"23505"});},async findByProviderIdentity(){return null;},async listForAccount(){return [];},async detachAtomically(){return false;}};
 const service=new ExternalIdentityRegistryService(repo,{generate:()=>"id-2" as IdentityId});
 await assert.rejects(service.attach({appId:"app" as AppId,appUserId:"user" as AppUserId,identity:{provider:"google",issuer:"https://accounts.google.com",subject:"sub",verifiedAt:new Date()}}),ExternalIdentityConflictError);
});

test("external identity dates are isolated across caller, repository, and service boundaries", async () => {
 const verifiedAt=new Date("2026-02-03T04:05:06.000Z");
 let persisted:any;
 let resolved:any;
 const repo={
  async attachAtomically(value:any){persisted=value;value.verifiedAt.setUTCFullYear(2030);},
  async resolveOrCreateAccountAtomically(value:any){resolved=value;value.identity.verifiedAt.setUTCFullYear(2031);return {appUserId:value.appUserId,created:true};},
  async findByProviderIdentity(){return persisted;},async listForAccount(){return [];},async detachAtomically(){return false;}
 };
 const service=new ExternalIdentityRegistryService(repo,{generate:()=>"isolated-id" as IdentityId});
 const identity={provider:"google",issuer:"https://accounts.google.com",subject:"subject",verifiedAt};
 const record=await service.attach({appId:"app" as AppId,appUserId:"user" as AppUserId,identity});
 assert.equal(verifiedAt.toISOString(),"2026-02-03T04:05:06.000Z");
 assert.equal(record.verifiedAt.toISOString(),"2026-02-03T04:05:06.000Z");
 assert.equal(persisted.verifiedAt.toISOString(),"2030-02-03T04:05:06.000Z");
 identity.verifiedAt.setUTCFullYear(2032);
 await service.resolveOrCreateAccount({appId:"app" as AppId,appUserId:"user" as AppUserId,identity});
 assert.equal(resolved.identity.verifiedAt.toISOString(),"2031-02-03T04:05:06.000Z");
});

test("external identity registry rejects invalid generated IDs and incomplete dependencies", async () => {
 const repo={async attachAtomically(){},async resolveOrCreateAccountAtomically(){return {appUserId:"user" as AppUserId,created:true};},
  async findByProviderIdentity(){return null;},async listForAccount(){return [];},async detachAtomically(){return false;}};
 assert.throws(()=>new ExternalIdentityRegistryService({} as never,{generate:()=>"id" as IdentityId}),/complete persistence contract/);
 const service=new ExternalIdentityRegistryService(repo,{generate:()=>" " as IdentityId});
 await assert.rejects(()=>service.attach({appId:"app" as AppId,appUserId:"user" as AppUserId,
  identity:{provider:"google",issuer:"issuer",subject:"subject",verifiedAt:new Date()}}),{code:"INVALID_EXTERNAL_IDENTITY"});
});


test("external identity lookup results are copied and lookup inputs are validated", async () => {
 const verifiedAt = new Date("2026-03-04T05:06:07.000Z");
 const stored = { id:"identity-1" as IdentityId, appId:"app" as AppId, appUserId:"user" as AppUserId,
  provider:"google" as const, issuer:"https://accounts.google.com", subject:"subject", verifiedAt };
 const repo = {
  async attachAtomically() {},
  async resolveOrCreateAccountAtomically() { return { appUserId:"user" as AppUserId, created:true }; },
  async findByProviderIdentity() { return stored; },
  async listForAccount() { return [stored]; },
  async detachAtomically() { return true; },
 };
 const service = new ExternalIdentityRegistryService(repo, { generate:()=>"id" as IdentityId });
 const found = await service.findAccount({ appId:"app" as AppId, provider:"google", issuer:stored.issuer, subject:stored.subject });
 const listed = await service.listForAccount({ appId:"app" as AppId, appUserId:"user" as AppUserId });
 assert.ok(found);
 found!.verifiedAt.setUTCFullYear(2035);
 listed[0]!.verifiedAt.setUTCFullYear(2036);
 assert.equal(stored.verifiedAt.toISOString(), "2026-03-04T05:06:07.000Z");
 assert.equal((await service.findAccount({ appId:"app" as AppId, provider:"google", issuer:stored.issuer, subject:stored.subject }))!.verifiedAt.toISOString(), "2026-03-04T05:06:07.000Z");
 await assert.rejects(service.findAccount({ appId:" " as AppId, provider:"google", issuer:stored.issuer, subject:stored.subject }), { code:"INVALID_EXTERNAL_IDENTITY" });
 await assert.rejects(service.listForAccount({ appId:"app" as AppId, appUserId:" " as AppUserId }), { code:"INVALID_EXTERNAL_IDENTITY" });
 await assert.rejects(service.detach({ appId:"app" as AppId, appUserId:"user" as AppUserId, identityId:" " as IdentityId }), { code:"INVALID_EXTERNAL_IDENTITY" });
});
