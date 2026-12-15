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
