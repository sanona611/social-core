import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { createAuditModule, AuditError } from "../src/index.js";
import type { ActorContext, DatabaseAdapter, TenantTransaction } from "@social-core/core-foundation";

const actor:ActorContext=Object.freeze({appId:"app-one",userId:"auditor"});
const rows:Record<string,unknown>[]=[];
let head:Record<string,unknown>|undefined;
const db:DatabaseAdapter={
 async transaction<T>(appId:string,work:(tx:TenantTransaction)=>Promise<T>):Promise<T>{
  const tx:TenantTransaction={appId,async query<R>(q:{text:string;values?:readonly unknown[]}){
   if(q.text.startsWith("INSERT INTO public.social_audit_chain_heads")){head??={sequence:0,last_hash:"0".repeat(64)};return {rows:[],rowCount:1};}
   if(q.text.startsWith("SELECT sequence,last_hash"))return {rows:head?[head as unknown as R]:[],rowCount:head?1:0};
   if(q.text.startsWith("INSERT INTO public.social_audit_events")){const v=q.values!;const row={app_id:appId,sequence:v[1],event_id:v[2],actor_type:"user",actor_id:v[3],action:v[4],resource_type:v[5],resource_id:v[6],outcome:v[7],reason_code:v[8],correlation_id:v[9],metadata:JSON.parse(String(v[10])),occurred_at:v[11],previous_hash:v[12],event_hash:v[13]};rows.push(row);return {rows:[],rowCount:1};}
   if(q.text.startsWith("UPDATE public.social_audit_chain_heads")){head={sequence:q.values![1],last_hash:q.values![2]};return {rows:[],rowCount:1};}
   if(q.text.startsWith("SELECT * FROM public.social_audit_events"))return {rows:rows as unknown as R[],rowCount:rows.length};
   return {rows:[],rowCount:0};
  }};
  return work(tx);
 },
 async close(){}
};
let allowed=true;
const module=createAuditModule({database:db,async authorize(){return allowed;}});
const services=await module.register({app:Object.freeze({id:"app-one"}),appId:"app-one",logger:{info(){},warn(){},error(){}},assertActor(value){if(value!==actor)throw new Error("untrusted actor");}});
test("records chained audit events and verifies the chain",async()=>{
 const one=await services.record(actor,{action:"profile.updated",resourceType:"profile",resourceId:"user-1",outcome:"success",correlationId:"req-1",metadata:{z:2,a:"safe"}});
 equal(one.sequence,"1");
 const two=await services.record(actor,{action:"message.sent",resourceType:"message",outcome:"success",correlationId:"req-2"});
 equal(two.sequence,"2");
 equal((await services.verify(actor)).valid,true);
 equal((await services.list(actor)).length,2);
});
test("rejects sensitive metadata and unauthorized access",async()=>{
 await rejects(services.record(actor,{action:"auth.login",resourceType:"session",outcome:"success",correlationId:"req-3",metadata:{access_token:"secret"}}),(e:unknown)=>e instanceof AuditError);
 allowed=false;
 await rejects(services.verify(actor),(e:unknown)=>e instanceof AuditError&&e.code==="FORBIDDEN");
});
